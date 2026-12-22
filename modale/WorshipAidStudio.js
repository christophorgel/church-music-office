/**
 * /modale/WorshipAidStudio.js — Worship Aid Studio für Beerdigungen (20.11.2026).
 * Links die echte Vorschau des Hefts (pdf.js), rechts die Elemente der Feier. Ein Klick auf ein Element
 * (in der Vorschau oder in der Liste) öffnet seine Einstellungen: ausblenden, umbenennen, neue Seite,
 * Noten an/aus, einzelne Notenzeilen (vom Server erkannt) und Strophen an-/abwählen. Jede Änderung baut
 * das Heft sofort neu (modale/FuneralWorshipAid.js) und wird am Dienst gespeichert (Dienste.WorshipAidLayout).
 * „Save lines as default" schreibt die gewählten Zeilen als Ausschnitt ans Werk (Works.WorshipAidCrop);
 * „Freehand excerpt…" öffnet das alte Rahmen-Werkzeug (modale/WorshipAidCropper.js).
 */
import { dataService } from '/src/core/data-service.js';
import { modalManager } from '/src/components/modal-manager.js';
import { notify } from '/src/core/notifications.js';
import { logger } from '/src/core/logger.js';
import { escapeHtml as esc } from '/src/core/utils.js';
import { loadPdfJs } from '/src/core/archive-completion/pdf-tools.js';
import { generateFuneralWorshipAid, collectWorshipAidData, clearWorshipAidCache, melodyInfo, worshipAidCopies, worshipAidMaxPages } from '/modale/FuneralWorshipAid.js';

const PREVIEW_DPI = 110;   // worship-aid-melody.php?preview=N
const PT = PREVIEW_DPI / 72;
/** gezogener Abstand: höchstens 1,5 Zeilen enger, höchstens eine halbe Seite mehr */
const clampSpace = (v) => Math.max(-18, Math.min(400, Math.round(v)));

function ensureStyles() {
    if (document.getElementById('was-css')) return;
    const st = document.createElement('style');
    st.id = 'was-css';
    st.textContent = `
        .mm-modal.was-modal { top: 2.5vh; left: 1.5vw; right: 1.5vw; margin: 0; width: auto; max-width: none; height: 95vh; max-height: 95vh;
            flex-direction: column; padding: 0; overflow: hidden; }
        .was-head { display: flex; align-items: center; gap: 12px; padding: 10px 16px; border-bottom: 1px solid var(--color-border, #e5e7eb); }
        .was-head .was-title { font-weight: 700; font-size: 1.05rem; color: #3d528f; }
        .was-head .was-sub { color: #64748b; font-size: .85rem; }
        .was-head .was-badge { padding: 2px 10px; border-radius: 999px; font-size: .8rem; font-weight: 600; background: #e8edf8; color: #3d528f; }
        .was-head .was-badge.bad { background: #fde8e8; color: #b42318; }
        .was-head .was-busy { color: #64748b; font-size: .8rem; visibility: hidden; }
        .was-head .was-busy.on { visibility: visible; }
        .was-head .was-x { border: 0; background: none; font-size: 26px; line-height: 1; cursor: pointer; color: #64748b; padding: 0 4px; }
        .was-main { flex: 1; display: flex; min-height: 0; }
        .was-pages { flex: 1; overflow: auto; background: #e9edf3; padding: 18px; display: flex; flex-direction: column; align-items: center; gap: 18px; }
        .was-page { position: relative; background: #fff; box-shadow: 0 2px 10px rgba(0,0,0,.15); }
        .was-page canvas { display: block; }
        .was-page .was-no { position: absolute; left: -34px; top: 0; color: #64748b; font-size: .8rem; }
        .was-hit { position: absolute; box-sizing: border-box; border: 2px solid transparent; border-radius: 4px; cursor: pointer; }
        .was-hit:hover { border-color: rgba(61,82,143,.45); background: rgba(61,82,143,.05); }
        .was-hit.sel { border-color: #3d528f; background: rgba(61,82,143,.08); }
        .was-side { width: 380px; border-left: 1px solid var(--color-border, #e5e7eb); overflow: auto; display: flex; flex-direction: column; }
        .was-edit { padding: 14px 16px; border-bottom: 1px solid var(--color-border, #e5e7eb); background: #f8fafc; }
        .was-edit h4 { margin: 0 0 2px; color: #3d528f; font-size: 1rem; }
        .was-edit .was-work { color: #64748b; font-size: .82rem; margin-bottom: 10px; }
        .was-edit label.was-chk { display: flex; align-items: center; gap: 8px; margin: 6px 0; font-size: .9rem; cursor: pointer; }
        .was-edit .was-field { margin: 8px 0; }
        .was-edit .was-field input[type=text] { width: 100%; box-sizing: border-box; }
        .was-edit .was-sub { font-weight: 600; font-size: .85rem; margin: 14px 0 6px; color: #334155; display: flex; align-items: center; gap: 8px; }
        .was-edit .was-sub small { font-weight: 400; color: #64748b; }
        .was-edit .was-hint { color: #64748b; font-size: .78rem; margin: 4px 0; }
        .was-rows { display: flex; flex-direction: column; gap: 6px; }
        .was-row { position: relative; border: 2px solid #3d528f; border-radius: 4px; background-color: #fff; background-repeat: no-repeat; cursor: pointer; }
        .was-row.off { border-color: #cbd5e1; opacity: .35; }
        .was-row span { position: absolute; left: 2px; top: 2px; background: #3d528f; color: #fff; font: 600 10px/15px system-ui; padding: 0 5px; border-radius: 3px; }
        .was-row.off span { background: #94a3b8; }
        .was-btns { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
        .was-verses label { display: flex; gap: 8px; align-items: baseline; font-size: .85rem; margin: 4px 0; cursor: pointer; }
        .was-verses label em { color: #64748b; font-style: normal; }
        .was-list { padding: 8px 0 16px; }
        .was-list .was-sec { display: flex; align-items: center; gap: 6px; padding: 10px 16px 4px; font-size: .75rem; letter-spacing: .08em; font-weight: 700; color: #3d528f; cursor: pointer; }
        .was-list .was-it { display: flex; align-items: center; gap: 6px; padding: 5px 16px 5px 26px; font-size: .88rem; cursor: pointer; }
        .was-list .was-it:hover, .was-list .was-sec:hover { background: #f1f5f9; }
        .was-list .sel { background: #e8edf8 !important; }
        .was-list .off .was-name { text-decoration: line-through; color: #94a3b8; }
        .was-list .was-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .was-list .was-name small { color: #64748b; }
        .was-list .was-eye { border: 0; background: none; cursor: pointer; font-size: 14px; padding: 0 2px; opacity: .7; }
        .was-list .was-eye:hover { opacity: 1; }
        .was-space { display: flex; align-items: center; gap: 6px; font-size: .88rem; margin: 6px 0 0; }
        .was-hit.drag { border-color: #3d528f; border-style: dashed; background: rgba(255,255,255,.92); z-index: 5; cursor: grabbing; box-shadow: 0 4px 14px rgba(0,0,0,.18); }
        .was-hit canvas { position: absolute; left: 0; top: 0; pointer-events: none; }
        .was-dragtip { position: absolute; right: 6px; top: -22px; background: #3d528f; color: #fff; font: 600 11px/18px system-ui; padding: 0 7px; border-radius: 3px; white-space: nowrap; }
        .was-vhit { position: absolute; box-sizing: border-box; border: 2px dashed transparent; border-radius: 3px; pointer-events: none; }
        .was-vhit.avail { border-color: rgba(217,119,6,.45); pointer-events: auto; cursor: move; z-index: 3; }
        .was-vhit.avail:hover { background: rgba(217,119,6,.06); }
        .was-vhit.vsel { border-color: #d97706; background: rgba(217,119,6,.08); pointer-events: auto; cursor: move; z-index: 4; }
        .was-vhit.drag { background: rgba(255,255,255,.92); box-shadow: 0 4px 14px rgba(0,0,0,.18); z-index: 6; }
        .was-vhit canvas { position: absolute; left: 0; top: 0; pointer-events: none; }
        .was-grip { display: none; position: absolute; left: -2px; top: -21px; background: #3d528f; color: #fff; font: 600 11px/19px system-ui; padding: 0 8px; border-radius: 4px 4px 0 0; cursor: grab; z-index: 6; white-space: nowrap; user-select: none; }
        .was-hit.sel .was-grip, .was-hit:hover .was-grip { display: block; }
        .was-hit.moving { opacity: .35; }
        .was-ghost { position: fixed; z-index: 100000; pointer-events: none; opacity: .88; background: #fff; border: 2px dashed #3d528f; border-radius: 4px; box-shadow: 0 6px 18px rgba(0,0,0,.25); overflow: hidden; }
        .was-ghost canvas { display: block; }
        .was-drop { position: absolute; height: 0; border-top: 3px solid #d97706; z-index: 7; pointer-events: none; }
        .was-drop span { position: absolute; left: 0; top: -21px; background: #d97706; color: #fff; font: 600 11px/18px system-ui; padding: 0 7px; border-radius: 3px; white-space: nowrap; }
        .was-list [draggable=true] { cursor: grab; }
        .was-list .dropb { box-shadow: inset 0 3px 0 #d97706; }
        .was-list .dropa { box-shadow: inset 0 -3px 0 #d97706; }
        .was-intro { padding: 14px 16px; color: #475569; font-size: .85rem; border-bottom: 1px solid var(--color-border, #e5e7eb); }
    `;
    document.head.appendChild(st);
}

/** Leere/Standard-Werte entfernen, damit das gespeicherte Layout klein bleibt. */
function clean(items) {
    for (const [k, e] of Object.entries(items)) {
        for (const [p, v] of Object.entries(e)) if (v === undefined || v === null || v === false && !['notation', 'hidden', 'noHead'].includes(p) || v === '') delete e[p];
        if (e.notation === true) delete e.notation;
        if (!Object.keys(e).length) delete items[k];
    }
    return items;
}

export async function openWorshipAidStudio(ctx) {
    ensureStyles();
    const data = collectWorshipAidData(ctx);
    // Beerdigung oder Hochzeit (22.11.2026) — nur die Texte des Studios unterscheiden sich
    const what = data.kind === 'wedding' ? 'wedding' : 'funeral';
    const WORSHIP_AID_MAX_PAGES = worshipAidMaxPages(data.kind);
    const subLine = data.kind === 'wedding' ? (data.name || 'No names of the couple entered') : (data.name ? `In loving memory of ${data.name}` : 'No name of the deceased entered');
    const layout = { items: structuredClone(data.layout?.items || {}), sectionOrder: data.layout?.sectionOrder ? [...data.layout.sectionOrder] : null, order: data.layout?.order ? [...data.layout.order] : null };
    const dienstId = data.id;
    clearWorshipAidCache();

    const box = document.createElement('div');
    box.className = 'mm-modal was-modal';
    box.innerHTML = `<div class="was-head">
            <div><div class="was-title">Worship Aid Studio</div><div class="was-sub">${esc([subLine, data.date].filter(Boolean).join(' · '))}</div></div>
            <span class="was-badge" data-pages>…</span><span class="was-busy" data-busy>Updating…</span>
            <span style="flex:1"></span>
            <button type="button" class="btn btn-secondary btn-sm" data-reset title="Undo all changes for this ${what}">Reset all</button>
            <button type="button" class="btn btn-primary btn-sm" data-download>Download PDF</button>
            <button type="button" class="was-x" data-close title="Close">&times;</button>
        </div>
        <div class="was-main"><div class="was-pages" data-pagebox></div><div class="was-side" data-side></div></div>`;
    document.body.appendChild(box);
    modalManager.open(box, { closeOnBackdrop: false, closeOnEsc: false, warnOnUnload: false, anchorToPrevious: false });
    const close = () => { flushSave(); try { modalManager.close(box); } catch { /* zu */ } box.remove(); };
    box.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !e.target.closest('input')) { e.stopPropagation(); close(); } });

    const pagebox = box.querySelector('[data-pagebox]');
    const side = box.querySelector('[data-side]');
    let selVerse = null;   // per Doppelklick gewählte Strophe („<Element>#v<Nr>")
    let current = null, selected = null, gen = 0, saveTimer = null, warnedNoId = false;

    // ---------- Speichern ----------
    const save = async () => {
        saveTimer = null;
        if (!dienstId) {
            if (!warnedNoId) { warnedNoId = true; notify.info(`Save the ${what} first — then these settings are kept.`); }
            return;
        }
        const val = (Object.keys(layout.items).length || layout.sectionOrder?.length || layout.order?.length) ? JSON.stringify(layout) : null;
        try {
            if (!(await dataService.update('Dienste', dienstId, { WorshipAidLayout: val }))) throw new Error('update failed');
            const rec = ctx.record;
            if (rec) { if (rec.fields) rec.fields.WorshipAidLayout = val; rec.WorshipAidLayout = val; }
        } catch (e) { logger.error('[WorshipAidStudio] save failed', e); notify.error('Could not save the worship aid settings'); }
    };
    const scheduleSave = () => { clearTimeout(saveTimer); saveTimer = setTimeout(save, 700); };
    const flushSave = () => { if (saveTimer) { clearTimeout(saveTimer); save(); } };

    const edit = (key) => (layout.items[key] ||= {});
    const change = (key, patch) => {
        Object.assign(edit(key), patch);
        clean(layout.items);
        scheduleSave();
        refresh();
    };

    // ---------- Vorschau ----------
    async function refresh() {
        const my = ++gen;
        box.querySelector('[data-busy]').classList.add('on');
        try {
            const out = await generateFuneralWorshipAid(data, { name: data.name, readings: data.readings, placeholders: true, layout });
            if (my !== gen) return;
            await loadPdfJs();
            const doc = await window.pdfjsLib.getDocument({ data: new Uint8Array(await out.blob.arrayBuffer()) }).promise;
            if (my !== gen) return;
            const width = Math.min(820, Math.max(420, pagebox.clientWidth - 80));
            const sc = width / 612;
            const frag = document.createDocumentFragment();
            for (let n = 1; n <= doc.numPages; n++) {
                const page = await doc.getPage(n);
                const vp = page.getViewport({ scale: sc * (window.devicePixelRatio || 1) });
                const cv = document.createElement('canvas');
                cv.width = vp.width; cv.height = vp.height;
                cv.style.width = `${width}px`; cv.style.height = `${792 * sc}px`;
                await page.render({ canvasContext: cv.getContext('2d'), viewport: vp }).promise;
                const wrap = document.createElement('div');
                wrap.className = 'was-page';
                wrap.dataset.sc = String(sc);
                wrap.dataset.page = String(n);
                wrap.style.width = `${width}px`;
                wrap.appendChild(cv);
                wrap.insertAdjacentHTML('beforeend', `<span class="was-no">${n}</span>`);
                // klickbare Flächen: je Element und Seite die Vereinigung seiner Blöcke
                const groups = new Map();
                for (const b of out.boxes.filter(x => x.page === n)) {
                    const g = groups.get(b.key);
                    if (g) { g.top = Math.min(g.top, b.top); g.bottom = Math.max(g.bottom, b.bottom); } else groups.set(b.key, { ...b });
                }
                for (const g of groups.values()) {
                    const hit = document.createElement('div');
                    hit.className = 'was-hit' + (g.key === selected ? ' sel' : '');
                    hit.dataset.key = g.key;
                    hit.title = 'Click to edit — drag up or down to change the space above it, or drag “Move” to put it somewhere else';
                    Object.assign(hit.style, { left: `${(g.x - 6) * sc}px`, top: `${g.top * sc}px`, width: `${(g.w + 12) * sc}px`, height: `${Math.max(14, g.bottom - g.top) * sc}px` });
                    hit.insertAdjacentHTML('beforeend', `<span class="was-grip" title="Drag to another place — also to another page">⠿ Move${g.key.startsWith('sec:') ? ' section' : ''}</span>`);
                    wrap.appendChild(hit);
                }
                // einzelne Strophen (Doppelklick): liegen über den Elementen, erst nach Doppelklick anfassbar
                for (const v of (out.vboxes || []).filter(x => x.page === n)) {
                    const d = document.createElement('div');
                    d.className = 'was-vhit' + (v.key === selVerse ? ' vsel' : '') + (v.parent === selected ? ' avail' : '');
                    d.dataset.vkey = v.key; d.dataset.parent = v.parent; d.dataset.n = String(v.n);
                    Object.assign(d.style, { left: `${v.x * sc}px`, top: `${v.top * sc}px`, width: `${v.w * sc}px`, height: `${(v.bottom - v.top) * sc}px` });
                    wrap.appendChild(d);
                }
                frag.appendChild(wrap);
            }
            if (my !== gen) return;
            const scroll = pagebox.scrollTop;
            pagebox.replaceChildren(frag);
            pagebox.scrollTop = scroll;
            current = out;
            // gespeicherte Abstände auf das Gedruckte kürzen — sonst „springt" das Ziehen scheinbar zurück
            let trimmed = false;
            for (const [k, eff] of Object.entries(out.spaces || {})) {
                const it = layout.items[k];
                if (it && Number(it.space) > 0 && eff < Number(it.space) - 0.5) { it.space = eff || undefined; trimmed = true; }
            }
            if (trimmed) { clean(layout.items); scheduleSave(); }
            if (wanted) {
                const got = out.spaces?.[wanted.key] ?? 0;
                if (got < wanted.value - 0.5) notify.info(`No more free room on this page — the space above is ${got} pt. Make room above it first (drag an element there up).`);
                wanted = null;
            }
            const badge = box.querySelector('[data-pages]');
            badge.textContent = `${out.pages} page${out.pages === 1 ? '' : 's'}${out.scale < 1 ? ` · text ${Math.round(out.scale * 100)} %` : ''}`;
            badge.classList.toggle('bad', out.pages > WORSHIP_AID_MAX_PAGES);
            badge.title = out.pages > WORSHIP_AID_MAX_PAGES ? `More than ${WORSHIP_AID_MAX_PAGES} pages — hide something or remove lines/verses` : 'Text gets smaller automatically to fit';
            renderSide();
        } catch (e) {
            logger.error('[WorshipAidStudio] preview failed', e);
            if (my === gen) notify.error('Could not build the preview');
        } finally {
            if (my === gen) box.querySelector('[data-busy]').classList.remove('on');
        }
    }

    // ---------- rechte Seite ----------
    const elOf = (key) => current?.elements.find(e => e.key === key);

    function renderSide() {
        const els = current?.elements || [];
        const sel = selected ? elOf(selected) : null;
        const editHtml = sel ? editor(sel) : `<div class="was-intro">Click an element in the preview or in the list to change it: hide it, rename it, start it on a new page, choose the verses and the lines of music. Changes are saved for this ${what} automatically.</div>`;
        let list = '';
        for (const e of els) {
            const off = e.hidden ? ' off' : '';
            const cls = (e.key === selected ? ' sel' : '') + off;
            const name = esc(e.edit?.label || e.label || '');
            const eye = `<button type="button" class="was-eye" data-eye="${esc(e.key)}" title="${e.ownHidden ? 'Show' : 'Hide'}">${e.ownHidden ? '🚫' : '👁'}</button>`;
            const arrows = `<button type="button" class="was-eye" data-move="${esc(e.section)}" data-dir="-1" title="Move this section up">▲</button><button type="button" class="was-eye" data-move="${esc(e.section)}" data-dir="1" title="Move this section down">▼</button>`;
            if (e.type === 'section') list += `<div class="was-sec${cls}" draggable="true" data-pick="${esc(e.key)}"><span class="was-name">${name.toUpperCase()}</span>${arrows}${eye}</div>`;
            else list += `<div class="was-it${cls}" draggable="true" data-pick="${esc(e.key)}"><span class="was-name">${name}${e.title ? ` <small>· ${esc(e.title)}</small>` : ''}</span>${e.sectionHidden ? '' : eye}</div>`;
        }
        side.innerHTML = editHtml + `<div class="was-list">${list}</div>`;
        if (sel) wireEditor(sel);
    }

    function editor(e) {
        const ed = e.edit || {};
        const isSec = e.type === 'section';
        let h = `<div class="was-edit" data-ed="${esc(e.key)}">
            <h4>${esc(isSec ? (ed.label || e.label).toUpperCase() : (ed.label || e.label))}</h4>
            ${e.title ? `<div class="was-work">${esc(e.title)}</div>` : '<div class="was-work"></div>'}
            <label class="was-chk"><input type="checkbox" data-show ${e.ownHidden ? '' : 'checked'} ${e.sectionHidden && !isSec ? 'disabled' : ''}> Show in the worship aid${e.sectionHidden && !isSec ? ' <small>(section hidden)</small>' : ''}</label>
            <div class="was-field"><input type="text" class="form-control" data-label placeholder="${esc(e.label)}" value="${esc(ed.label || '')}" title="Title in the worship aid"></div>
            ${isSec ? `<div class="was-btns"><button type="button" class="btn btn-secondary btn-sm" data-move="${esc(e.section)}" data-dir="-1">▲ Move section up</button><button type="button" class="btn btn-secondary btn-sm" data-move="${esc(e.section)}" data-dir="1">▼ Move section down</button></div>`
                : `<label class="was-chk"><input type="checkbox" data-break ${ed.breakBefore ? 'checked' : ''}> Start on a new page</label>`}
            <div class="was-space">Space above: <button type="button" class="btn btn-secondary btn-sm" data-space="-6">−</button>
                <b>${(() => { const v = effSpace(e.key); return v ? (v > 0 ? '+' : '') + Math.round(v) + ' pt' : 'normal'; })()}</b>
                <button type="button" class="btn btn-secondary btn-sm" data-space="6">+</button>
                ${Number(ed.space) ? '<button type="button" class="btn btn-secondary btn-sm" data-space="0">Reset</button>' : ''}</div>
            ${ed.verseOffsets && Object.keys(ed.verseOffsets).length ? `<div class="was-btns"><button type="button" class="btn btn-secondary btn-sm" data-vreset>Reset moved verses (${Object.keys(ed.verseOffsets).length})</button></div>` : ''}
            <div class="was-hint">Verses of the selected piece have an orange frame — drag one to move just that verse.</div>
            <div class="was-hint">Or drag the element up or down in the preview. Extra space only uses free room on its page — nothing moves to the next page.</div>
            <div class="was-hint">Drag it over another element or onto another page to move it there (orange line) — also in the list below.</div>
            ${e.canFull ? `<label class="was-chk"><input type="checkbox" data-full ${ed.fullText ? 'checked' : ''}> Print the full text (Our Father, “Deliver us…”, doxology)</label>` : ''}
            ${e.type === 'responses' ? '<div class="was-hint">Spoken dialogue: the priest’s part plain, the people’s response in bold.</div>' : ''}`;
        if (e.notationWork) {
            h += `<label class="was-chk"><input type="checkbox" data-notation ${ed.notation === false ? '' : 'checked'}> Show the music</label>`;
            if (e.canHead && ed.notation !== false) h += `<label class="was-chk"><input type="checkbox" data-nohead ${(ed.noHead ?? !!e.noHeadDefault) ? 'checked' : ''}> Leave out the heading above the music</label>`;
            if (ed.notation !== false && e.rows > 1) {
                h += `<div class="was-sub">Lines of music <small>${Array.isArray(ed.rows) ? `${ed.rows.length} of ${e.rows}` : 'piece default'}</small></div>
                    <div class="was-hint">Click a line to leave it out or bring it back.</div>
                    <div class="was-rows" data-rows><div class="was-hint">Loading…</div></div>
                    <div class="was-btns">
                        ${Array.isArray(ed.rows) ? '<button type="button" class="btn btn-secondary btn-sm" data-rows-default>Use piece default</button><button type="button" class="btn btn-secondary btn-sm" data-rows-save title="Use these lines for this piece in every worship aid">Save lines as default for this piece</button>' : ''}
                        <button type="button" class="btn btn-secondary btn-sm" data-freehand title="Draw your own frames on the melody page">Freehand excerpt…</button>
                    </div>`;
            } else if (ed.notation !== false) {
                h += `<div class="was-btns"><button type="button" class="btn btn-secondary btn-sm" data-freehand title="Draw your own frames on the melody page">Freehand excerpt…</button></div>`;
            }
        }
        if (e.verses?.length > 1 || (e.verses?.length && e.type === 'music')) {
            const keep = Array.isArray(ed.verses) ? ed.verses : e.verses.map(v => v.n);
            h += `<div class="was-sub">Verses as text <small>${keep.length} of ${e.verses.length}</small></div>
                <div class="was-hint">Printed as text when the music shows only part of the piece or there is no melody file.</div>
                <div class="was-verses">${e.verses.map(v => `<label><input type="checkbox" data-verse="${v.n}" ${keep.includes(v.n) ? 'checked' : ''}><span>${v.n}. <em>${esc(v.text)}…</em></span></label>`).join('')}</div>`;
        }
        return h + '</div>';
    }

    async function wireEditor(e) {
        const ed = side.querySelector('[data-ed]');
        if (!ed) return;
        const key = e.key;
        ed.querySelector('[data-show]')?.addEventListener('change', (ev) => change(key, { hidden: !ev.target.checked }));
        const lbl = ed.querySelector('[data-label]');
        lbl?.addEventListener('change', () => change(key, { label: lbl.value.trim() }));
        lbl?.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') lbl.blur(); });
        ed.querySelector('[data-full]')?.addEventListener('change', (ev) => change(key, { fullText: ev.target.checked }));
        ed.querySelector('[data-vreset]')?.addEventListener('click', () => change(key, { verseOffsets: undefined }));
        ed.querySelectorAll('[data-space]').forEach(b => b.addEventListener('click', () => {
            const d = Number(b.dataset.space);
            if (d > 0) wanted = { key, value: clampSpace(effSpace(key) + d) };
            change(key, { space: d === 0 ? undefined : clampSpace(effSpace(key) + d) });
        }));
        ed.querySelector('[data-break]')?.addEventListener('change', (ev) => change(key, { breakBefore: ev.target.checked }));
        ed.querySelector('[data-nohead]')?.addEventListener('change', (ev) => { edit(key).noHead = ev.target.checked; change(key, {}); });
        ed.querySelector('[data-notation]')?.addEventListener('change', (ev) => change(key, { notation: ev.target.checked ? undefined : false }));
        ed.querySelectorAll('[data-verse]').forEach(cb => cb.addEventListener('change', () => {
            const keep = [...ed.querySelectorAll('[data-verse]')].filter(x => x.checked).map(x => Number(x.dataset.verse));
            change(key, { verses: keep.length === e.verses.length ? undefined : keep });
        }));
        ed.querySelector('[data-rows-default]')?.addEventListener('click', () => change(key, { rows: undefined }));
        ed.querySelector('[data-freehand]')?.addEventListener('click', async () => {
            const { openCropper } = await import('/modale/WorshipAidCropper.js');
            const ok = await openCropper(e.notationWork, e.title || e.label);
            if (ok) { clearWorshipAidCache(e.notationWork); change(key, { rows: undefined }); }
        });
        ed.querySelector('[data-rows-save]')?.addEventListener('click', async (ev) => {
            const btn = ev.currentTarget; btn.disabled = true;
            try {
                const j = await melodyInfo(e.notationWork);
                const keep = layout.items[key]?.rows || [];
                const rects = [];
                j.rows.forEach((r, i) => {
                    if (!keep.includes(i)) return;
                    const last = rects[rects.length - 1];
                    if (last && last._i === i - 1 && last.page === r.page) { last.h = r.t + r.h - last.t; last._i = i; } else rects.push({ page: r.page, l: r.l, t: r.t, w: r.w, h: r.h, _i: i });
                });
                if (!rects.length) throw new Error('no lines');
                rects.forEach(r => delete r._i);
                if (!(await dataService.update('Works', e.notationWork, { WorshipAidCrop: JSON.stringify({ fileId: j.fileId, rects }) }))) throw new Error('update failed');
                notify.success('Saved as the default excerpt of this piece');
                clearWorshipAidCache(e.notationWork);
                change(key, { rows: undefined });
            } catch (err) { logger.error('[WorshipAidStudio] save default failed', err); notify.error('Could not save the excerpt'); btn.disabled = false; }
        });
        // Zeilen-Vorschau
        const rowsBox = ed.querySelector('[data-rows]');
        if (rowsBox) {
            const j = await melodyInfo(e.notationWork);
            if (!rowsBox.isConnected) return;
            if (!j?.rows?.length) { rowsBox.innerHTML = '<div class="was-hint">No lines found on this melody page.</div>'; return; }
            const keep = Array.isArray(layout.items[key]?.rows) ? layout.items[key].rows : null;
            // ohne eigene Auswahl: die Zeilen, die im Ausschnitt des Werks liegen (sonst alle)
            const inDefault = (r) => !j.cropped || j.pages.some(p => p.page === r.page && r.t + r.h / 2 > p.t && r.t + r.h / 2 < p.t + p.h);
            const W = 330;
            rowsBox.innerHTML = j.rows.map((r, i) => {
                const f = W / (r.w * PT);
                const on = keep ? keep.includes(i) : inDefault(r);
                const pw = (j.sizes?.[r.page]?.w || 612) * PT * f;
                return `<div class="was-row${on ? '' : ' off'}" data-row="${i}" style="width:${W}px;height:${Math.round(r.h * PT * f)}px;background-image:url('/api/worship-aid-melody.php?work=${encodeURIComponent(e.notationWork)}&preview=${r.page}');background-size:${pw}px auto;background-position:-${r.l * PT * f}px -${r.t * PT * f}px"><span>${i + 1}</span></div>`;
            }).join('');
            rowsBox.querySelectorAll('[data-row]').forEach(div => div.addEventListener('click', () => {
                const i = Number(div.dataset.row);
                const cur = Array.isArray(layout.items[key]?.rows) ? [...layout.items[key].rows] : j.rows.map((r, k) => k).filter(k => inDefault(j.rows[k]));
                const next = cur.includes(i) ? cur.filter(x => x !== i) : [...cur, i].sort((a, b) => a - b);
                change(key, { rows: next });
            }));
        }
    }

    // ---------- Ziehen: Abstand über einem Element (Dienste.WorshipAidLayout.items[key].space, pt) ----------
    let dragged = false, wanted = null;
    /** gedruckter Abstand über einem Element (gespeicherte Werte können größer sein, als die Seite hergibt) */
    const MIN_GAP_GIVE = 6;   // so weit darf ein Element an das nächste heranrücken (pt unter dem normalen Abstand)
    /** nächstes Element auf derselben Seite (Zeichenreihenfolge), für das Ziehen ohne Mitschieben */
    const nextOnPage = (key, page) => {
        const list = (current?.boxes || []).filter(b => b.page === page);
        let last = -1;
        list.forEach((b, i) => { if (b.key === key) last = i; });
        return last >= 0 ? (list.slice(last + 1).find(b => b.key !== key)?.key || null) : null;
    };
    const effSpace = (key) => current?.spaces?.[key] ?? (Number(layout.items[key]?.space) || 0);
    pagebox.addEventListener('dblclick', (ev) => {
        const wrap = ev.target.closest('.was-page');
        if (!wrap) return;
        const r = wrap.getBoundingClientRect();
        const px = ev.clientX - r.left, py = ev.clientY - r.top;
        const v = [...wrap.querySelectorAll('.was-vhit')].find(d => px >= d.offsetLeft && px <= d.offsetLeft + d.offsetWidth && py >= d.offsetTop && py <= d.offsetTop + d.offsetHeight);
        pagebox.querySelectorAll('.was-vhit.vsel').forEach(d => d.classList.remove('vsel'));
        selVerse = v ? v.dataset.vkey : null;
        if (v) { v.classList.add('vsel'); selected = v.dataset.parent; renderSide(); notify.info(`Verse ${v.dataset.n} selected — drag it anywhere. Click elsewhere to finish.`); }
    });
    pagebox.addEventListener('pointerdown', (ev) => {
        const vh = ev.target.closest('.was-vhit.vsel, .was-vhit.avail');
        if (vh && ev.button === 0) { dragVerse(ev, vh); return; }
        if (selVerse && !vh) { selVerse = null; pagebox.querySelectorAll('.was-vhit.vsel').forEach(d => d.classList.remove('vsel')); }
        const hit = ev.target.closest('.was-hit');
        if (!hit || ev.button !== 0) return;
        if (ev.target.closest('.was-grip')) { dragMove(ev, hit); return; }
        const wrap = hit.closest('.was-page');
        const sc = Number(wrap.dataset.sc) || 1;
        const key = hit.dataset.key;
        const y0 = ev.clientY;
        let dy = 0, started = false, tip = null, moveTo = null;
        // Ziehen über ein anderes Element oder auf eine andere Seite = verschieben (statt nur Abstand)
        const unit = unitOf(key);
        const order = (current?.elements || []).map(e => e.key);
        const vis = new Set((current?.boxes || []).map(b => b.key));
        const nextKey = order.slice(order.indexOf(unit[unit.length - 1]) + 1).find(k => vis.has(k) && !unit.includes(k)) || null;
        const prevKey = [...order.slice(0, order.indexOf(unit[0]))].reverse().find(k => vis.has(k)) || null;
        const line = document.createElement('div');
        line.className = 'was-drop';
        line.innerHTML = '<span></span>';
        const titleOf = (k) => { const e = elOf(k); return e ? (e.edit?.label || e.label || '') : ''; };
        const startDrag = () => {
            started = true;
            // Ausschnitt der Seite mitnehmen, damit man sieht, was wandert
            const src = wrap.querySelector('canvas');
            const r = src.width / src.clientWidth;
            const cv = document.createElement('canvas');
            cv.width = hit.offsetWidth * r; cv.height = hit.offsetHeight * r;
            cv.style.width = `${hit.offsetWidth}px`; cv.style.height = `${hit.offsetHeight}px`;
            cv.getContext('2d').drawImage(src, hit.offsetLeft * r, hit.offsetTop * r, cv.width, cv.height, 0, 0, cv.width, cv.height);
            hit.appendChild(cv);
            tip = document.createElement('span'); tip.className = 'was-dragtip'; hit.appendChild(tip);
            hit.classList.add('drag');
        };
        const move = (e) => {
            dy = e.clientY - y0;
            if (!started && Math.abs(dy) > 4) startDrag();
            if (!started) return;
            hit.style.transform = `translateY(${dy}px)`;
            const t = dropTarget(e.clientX, e.clientY, unit);
            const same = !t || (t.wrap === wrap && ((t.before && t.before === nextKey) || (t.after && t.after === prevKey)));
            moveTo = same ? null : t;
            if (moveTo) {
                Object.assign(line.style, { left: `${(t.x - 6) * t.sc}px`, width: `${(t.w + 12) * t.sc}px`, top: `${t.y * t.sc}px` });
                line.querySelector('span').textContent = t.pageStart ? `Start page ${t.wrap.dataset.page} here` : t.before ? `Move before “${titleOf(t.before)}”` : `Move after “${titleOf(t.after)}”`;
                if (line.parentNode !== t.wrap) t.wrap.appendChild(line);
                tip.textContent = 'move';
            } else {
                line.remove();
                const pt = Math.round(dy / sc);
                tip.textContent = `${pt > 0 ? '+' : ''}${pt} pt`;
            }
            // am Rand der Vorschau weiterblättern
            const pr = pagebox.getBoundingClientRect();
            if (e.clientY < pr.top + 50) pagebox.scrollTop -= 12; else if (e.clientY > pr.bottom - 50) pagebox.scrollTop += 12;
        };
        const up = () => {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
            line.remove();
            if (!started) return;
            dragged = true; setTimeout(() => { dragged = false; }, 50);
            selected = key;
            if (moveTo) { hit.style.transform = ''; applyMove(key, moveTo); return; }
            let pt = Math.round(dy / sc);
            // nur der Abstand zwischen diesem und dem nächsten Element ändert sich: das nächste Element bleibt stehen
            const nk = nextOnPage(key, Number(wrap.dataset.page));
            if (nk) {
                const effN = effSpace(nk);
                if (pt > 0) pt = Math.min(pt, effN + MIN_GAP_GIVE);            // nicht in das nächste Element hineinschieben
                const mine = Math.max(-MIN_GAP_GIVE, clampSpace(effSpace(key) + pt));   // nicht in das Element darüber
                pt = mine - effSpace(key);
                edit(key).space = mine || undefined;
                edit(nk).space = Math.round(effN - pt) || undefined;
                clean(layout.items); scheduleSave(); refresh();
                return;
            }
            const next = clampSpace(effSpace(key) + pt);
            wanted = pt > 0 ? { key, value: next } : null;
            change(key, { space: next || undefined });
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
        ev.preventDefault();
    });

    // ---------- Verschieben: Element (oder Rubrik mit Inhalt) an eine andere Stelle, auch auf eine andere Seite ----------
    /** ein Element bzw. eine Rubrik samt ihren Elementen */
    const unitOf = (key) => {
        const keys = (current?.elements || []).map(e => e.key);
        const i = keys.indexOf(key);
        if (i < 0) return [key];
        if (!key.startsWith('sec:')) return [key];
        let j = i + 1;
        while (j < keys.length && !keys[j].startsWith('sec:')) j++;
        return keys.slice(i, j);
    };
    /**
     * Neue Reihenfolge: `unit` vor `before` bzw. hinter `after` einsetzen. pageStart = oben auf einer Seite abgelegt →
     * dort beginnt das Element eine neue Seite. Ein Seitenumbruch, den das Element mitbrachte, bleibt an seiner alten Stelle.
     */
    function applyMove(key, target) {
        const els = current?.elements || [];
        const keys = els.map(e => e.key);
        const unit = unitOf(key);
        // eine Rubrik landet immer zwischen zwei Rubriken, nie mitten in einer anderen
        if (key.startsWith('sec:') && !(target.before || '').startsWith('sec:')) {
            const ref = target.before || target.after;
            const i = keys.indexOf(ref);
            const nextSec = keys.slice(i + 1).find(k => k.startsWith('sec:') && !unit.includes(k));
            target = nextSec ? { before: nextSec } : { after: keys.filter(k => !unit.includes(k)).pop() };
        }
        if (target.before && unit.includes(target.before)) return;
        if (target.after && unit.includes(target.after)) return;
        const rest = keys.filter(k => !unit.includes(k));
        let idx = target.before ? rest.indexOf(target.before) : rest.indexOf(target.after) + 1;
        if (idx < 0) return;
        // hinter einer Rubrik-Überschrift abgelegt, deren Inhalt folgt: an den Anfang dieser Rubrik (= direkt dahinter)
        rest.splice(idx, 0, ...unit);
        if (rest.join('|') === keys.join('|')) return;
        const vis = (k) => els.find(e => e.key === k && !e.hidden);
        const lastI = keys.indexOf(unit[unit.length - 1]);
        const oldNext = keys.slice(lastI + 1).find(k => vis(k) && !unit.includes(k));
        const own = layout.items[key] || {};
        if (own.breakBefore && oldNext && oldNext !== target.before) edit(oldNext).breakBefore = true;
        edit(key).breakBefore = undefined; edit(key).space = undefined;
        if (target.pageStart) {
            edit(key).breakBefore = true;
            if (target.before && layout.items[target.before]) layout.items[target.before].breakBefore = undefined;
        }
        layout.order = rest;
        selected = key;
        clean(layout.items); scheduleSave(); refresh();
    }
    /** nächste Ablagestelle zur Mausposition: Linie vor einem Element oder hinter dem letzten Element einer Seite */
    function dropTarget(cx, cy, unit) {
        const wraps = [...pagebox.querySelectorAll('.was-page')];
        if (!wraps.length || !current) return null;
        let wrap = wraps.find(w => { const r = w.getBoundingClientRect(); return cy >= r.top - 9 && cy <= r.bottom + 9; });
        if (!wrap) wrap = wraps.reduce((a, w) => { const r = w.getBoundingClientRect(), d = Math.min(Math.abs(cy - r.top), Math.abs(cy - r.bottom)); return !a || d < a.d ? { w, d } : a; }, null).w;
        const n = Number(wrap.dataset.page), sc = Number(wrap.dataset.sc) || 1;
        const py = (cy - wrap.getBoundingClientRect().top) / sc;
        const groups = new Map();
        for (const b of current.boxes.filter(x => x.page === n && !unit.includes(x.key))) {
            const g = groups.get(b.key);
            if (g) { g.top = Math.min(g.top, b.top); g.bottom = Math.max(g.bottom, b.bottom); } else groups.set(b.key, { key: b.key, top: b.top, bottom: b.bottom, x: b.x, w: b.w });
        }
        const list = [...groups.values()].sort((a, b) => a.top - b.top);
        if (!list.length) return null;
        const cands = list.map((g, i) => ({ before: g.key, y: g.top - 5, pageStart: i === 0 && n > 1 }));
        const last = list[list.length - 1];
        cands.push({ after: last.key, y: last.bottom + 5 });
        const best = cands.reduce((a, c) => Math.abs(c.y - py) < Math.abs(a.y - py) ? c : a);
        return { ...best, wrap, sc, x: Math.min(...list.map(g => g.x)), w: Math.max(...list.map(g => g.x + g.w)) - Math.min(...list.map(g => g.x)) };
    }
    function dragMove(ev, hit) {
        const key = hit.dataset.key;
        const unit = unitOf(key);
        const wrap0 = hit.closest('.was-page');
        const src = wrap0.querySelector('canvas'), r = src.width / src.clientWidth;
        const w = Math.min(hit.offsetWidth, 420), h = Math.min(hit.offsetHeight, 180);
        const ghost = document.createElement('div');
        ghost.className = 'was-ghost';
        const cv = document.createElement('canvas');
        cv.width = w * r; cv.height = h * r; cv.style.width = `${w}px`; cv.style.height = `${h}px`;
        cv.getContext('2d').drawImage(src, hit.offsetLeft * r, hit.offsetTop * r, cv.width, cv.height, 0, 0, cv.width, cv.height);
        ghost.appendChild(cv);
        const line = document.createElement('div');
        line.className = 'was-drop';
        line.innerHTML = '<span></span>';
        let target = null, started = false, lastEv = ev, raf = null;
        const x0 = ev.clientX, y0 = ev.clientY;
        const title = (k) => { const e = elOf(k); return e ? (e.edit?.label || e.label || '') : ''; };
        const place = (e) => {
            ghost.style.left = `${e.clientX + 14}px`; ghost.style.top = `${e.clientY + 10}px`;
            target = dropTarget(e.clientX, e.clientY, unit);
            if (!target) { line.remove(); return; }
            Object.assign(line.style, { left: `${(target.x - 6) * target.sc}px`, width: `${(target.w + 12) * target.sc}px`, top: `${target.y * target.sc}px` });
            line.querySelector('span').textContent = target.pageStart ? `Start page ${target.wrap.dataset.page} here` : target.before ? `Put before “${title(target.before)}”` : `Put after “${title(target.after)}”`;
            if (line.parentNode !== target.wrap) target.wrap.appendChild(line);
        };
        // am Rand der Vorschau automatisch weiterblättern
        const tick = () => {
            raf = null;
            if (!started) return;
            const pr = pagebox.getBoundingClientRect();
            const d = lastEv.clientY < pr.top + 60 ? -1 : lastEv.clientY > pr.bottom - 60 ? 1 : 0;
            if (d) { pagebox.scrollTop += d * 14; place(lastEv); raf = requestAnimationFrame(tick); }
        };
        const move = (e) => {
            lastEv = e;
            if (!started && Math.hypot(e.clientX - x0, e.clientY - y0) > 4) {
                started = true;
                document.body.appendChild(ghost);
                unit.forEach(k => pagebox.querySelectorAll(`.was-hit[data-key="${CSS.escape(k)}"]`).forEach(x => x.classList.add('moving')));
            }
            if (!started) return;
            place(e);
            if (!raf) raf = requestAnimationFrame(tick);
        };
        const up = () => {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
            if (raf) cancelAnimationFrame(raf);
            ghost.remove(); line.remove();
            pagebox.querySelectorAll('.was-hit.moving').forEach(x => x.classList.remove('moving'));
            if (!started) return;
            dragged = true; setTimeout(() => { dragged = false; }, 50);
            if (target) applyMove(key, target);
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
        ev.preventDefault();
        ev.stopPropagation();
    }
    // Liste rechts: Einträge per Ziehen umsortieren
    let listDrag = null;
    side.addEventListener('dragstart', (ev) => {
        const row = ev.target.closest?.('.was-list [data-pick]');
        if (!row) return;
        listDrag = row.dataset.pick;
        ev.dataTransfer.effectAllowed = 'move';
        try { ev.dataTransfer.setData('text/plain', listDrag); } catch { /* egal */ }
    });
    const clearMarks = () => side.querySelectorAll('.dropb, .dropa').forEach(x => x.classList.remove('dropb', 'dropa'));
    side.addEventListener('dragover', (ev) => {
        if (!listDrag) return;
        const row = ev.target.closest('.was-list [data-pick]');
        if (!row) return;
        ev.preventDefault();
        const r = row.getBoundingClientRect();
        clearMarks();
        row.classList.add(ev.clientY < r.top + r.height / 2 ? 'dropb' : 'dropa');
    });
    side.addEventListener('dragend', () => { listDrag = null; clearMarks(); });
    side.addEventListener('drop', (ev) => {
        if (!listDrag) return;
        const row = ev.target.closest('.was-list [data-pick]');
        const k = listDrag; listDrag = null;
        const before = row?.classList.contains('dropb');
        clearMarks();
        if (!row) return;
        ev.preventDefault();
        applyMove(k, before ? { before: row.dataset.pick } : { after: row.dataset.pick });
    });

    function dragVerse(ev, vh) {
        const wrap = vh.closest('.was-page');
        const sc = Number(wrap.dataset.sc) || 1;
        const x0 = ev.clientX, y0 = ev.clientY;
        let dx = 0, dy = 0, started = false;
        const move = (e) => {
            dx = e.clientX - x0; dy = e.clientY - y0;
            if (!started && Math.hypot(dx, dy) > 3) {
                started = true;
                const src = wrap.querySelector('canvas'), r = src.width / src.clientWidth;
                const cv = document.createElement('canvas');
                cv.width = vh.offsetWidth * r; cv.height = vh.offsetHeight * r;
                cv.style.width = `${vh.offsetWidth}px`; cv.style.height = `${vh.offsetHeight}px`;
                cv.getContext('2d').drawImage(src, vh.offsetLeft * r, vh.offsetTop * r, cv.width, cv.height, 0, 0, cv.width, cv.height);
                vh.appendChild(cv); vh.classList.add('drag');
            }
            if (started) vh.style.transform = `translate(${dx}px, ${dy}px)`;
        };
        const up = () => {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
            if (!started) return;
            dragged = true; setTimeout(() => { dragged = false; }, 50);
            const key = vh.dataset.parent, n = vh.dataset.n;
            const offs = { ...(layout.items[key]?.verseOffsets || {}) };
            const o = offs[n] || { dx: 0, dy: 0 };
            offs[n] = { dx: Math.round((Number(o.dx) || 0) + dx / sc), dy: Math.round((Number(o.dy) || 0) + dy / sc) };
            if (!offs[n].dx && !offs[n].dy) delete offs[n];
            change(key, { verseOffsets: Object.keys(offs).length ? offs : undefined });
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
        ev.preventDefault();
    }

    // ---------- Klicks ----------
    box.addEventListener('click', (ev) => {
        if (dragged) return;
        if (ev.target.closest('[data-close]')) { close(); return; }
        const eye = ev.target.closest('[data-eye]');
        if (eye) { ev.stopPropagation(); const k = eye.dataset.eye; change(k, { hidden: !elOf(k)?.ownHidden }); return; }
        const mv = ev.target.closest('[data-move]');
        if (mv) {
            ev.stopPropagation();
            // Rubrik samt ihren Elementen mit der Nachbar-Rubrik tauschen (über layout.order, damit verschobene Elemente bleiben)
            const groups = [];
            for (const x of current?.elements || []) { if (x.type === 'section' || !groups.length) groups.push({ sec: x.type === 'section' ? x.section : null, keys: [] }); groups[groups.length - 1].keys.push(x.key); }
            const i = groups.findIndex(g => g.sec === mv.dataset.move), j = i + Number(mv.dataset.dir);
            if (i < 0 || j < 0 || j >= groups.length || groups[j].sec == null) return;
            [groups[i], groups[j]] = [groups[j], groups[i]];
            layout.order = groups.flatMap(g => g.keys);
            scheduleSave(); refresh();
            return;
        }
        const pick = ev.target.closest('[data-pick], .was-hit');
        if (pick) {
            selected = pick.dataset.pick || pick.dataset.key;
            pagebox.querySelectorAll('.was-hit').forEach(h => h.classList.toggle('sel', h.dataset.key === selected));
            pagebox.querySelectorAll('.was-vhit').forEach(d => d.classList.toggle('avail', d.dataset.parent === selected));
            renderSide();
            if (pick.dataset.pick) pagebox.querySelector(`.was-hit[data-key="${CSS.escape(selected)}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
            return;
        }
        if (ev.target.closest('[data-reset]')) {
            if (!Object.keys(layout.items).length && !layout.sectionOrder && !layout.order) return;
            layout.items = {}; layout.sectionOrder = null; layout.order = null;
            scheduleSave(); refresh();
            notify.info(`All changes for this ${what} were undone`);
            return;
        }
        if (ev.target.closest('[data-download]')) {
            if (!current) return;
            const a = document.createElement('a');
            a.href = URL.createObjectURL(current.blob); a.download = current.fileName;
            document.body.appendChild(a); a.click(); a.remove();
            setTimeout(() => URL.revokeObjectURL(a.href), 4000);
            const copies = worshipAidCopies(data.attendance);
            if (current.pages > WORSHIP_AID_MAX_PAGES) notify.warning(`The worship aid has ${current.pages} pages — more than ${WORSHIP_AID_MAX_PAGES}.`);
            else notify.success(`Worship aid downloaded (${current.pages} page${current.pages === 1 ? '' : 's'})`
                + (copies ? ` — print ${copies} copies (expected ${data.attendance} + 15)` : ' — no expected attendance entered')
                + (data.name ? '' : data.kind === 'wedding' ? ' — no names of the couple entered' : ' — no name of the deceased entered'));
        }
    });

    pagebox.innerHTML = '<div style="color:#64748b;margin-top:40px">Building the worship aid…</div>';
    side.innerHTML = '<div class="was-intro">Loading…</div>';
    refresh();
}
