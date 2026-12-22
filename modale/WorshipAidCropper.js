/**
 * /modale/WorshipAidCropper.js — Noten-Ausschnitte fürs Worship Aid (25.10.2026).
 * „✂ Excerpts" im Funeral-Fenster listet die Gemeindegesänge der Feier; je Stück zieht man auf der
 * Melody-Datei einen oder mehrere Rahmen (z. B. Kehrvers und Strophe). Die Rahmen kommen in dieser
 * Reihenfolge untereinander ins Heft (modale/FuneralWorshipAid.js), als Vektor wie das Original.
 * Gespeichert in Works.WorshipAidCrop = {fileId, rects:[{page, l, t, w, h}]} (pt, von links oben der CropBox);
 * ohne Rahmen gilt die ganze Melody-Seite ohne weißen Rand; {mode:'none'} = „No notation" (nur die Titelzeile).
 * „Verses": Strophen als Text (Works.Verses) — das Heft druckt sie unter einen Ausschnitt. Bilder/Maße: api/worship-aid-melody.php.
 */
import { dataService } from '/src/core/data-service.js';
import { modalManager } from '/src/components/modal-manager.js';
import { notify } from '/src/core/notifications.js';
import { logger } from '/src/core/logger.js';
import { escapeHtml as esc } from '/src/core/utils.js';
import { isCongregational } from '/src/core/license-info.js';
import { worshipAidPieces } from '/modale/FuneralWorshipAid.js';

const api = (work, q = '') => `/api/worship-aid-melody.php?work=${encodeURIComponent(work)}${q}`;
const info = async (work) => {
    const r = await fetch(api(work), { credentials: 'same-origin' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
};

function ensureStyles() {
    if (!document.getElementById('absence-modal-css')) {
        const link = document.createElement('link');
        link.id = 'absence-modal-css'; link.rel = 'stylesheet';
        const v = document.querySelector('meta[name="app-version"]')?.content || '';
        link.href = `/modale/styles/absence-modal.css${v ? `?v=${v}` : ''}`;
        document.head.appendChild(link);
    }
    if (document.getElementById('wac-css')) return;
    const st = document.createElement('style');
    st.id = 'wac-css';
    st.textContent = `
        .wac-modal { width: min(980px, 96vw); max-width: 96vw; }
        .wac-modal .abs-body { display: flex; flex-direction: column; gap: 10px; }
        .wac-pages { display: flex; gap: 6px; flex-wrap: wrap; }
        .wac-pages button.active { background: var(--color-primary, #3d528f); color: #fff; }
        .wac-stage { position: relative; align-self: center; width: min(760px, 100%); user-select: none; touch-action: none; cursor: crosshair;
            border: 1px solid var(--color-border, #e5e7eb); max-height: 68vh; overflow: auto; }
        .wac-stage img { display: block; width: 100%; height: auto; pointer-events: none; }
        .wac-rect { position: absolute; box-sizing: border-box; border: 2px solid #3d528f; background: rgba(61, 82, 143, .12); pointer-events: none; }
        .wac-rect span { position: absolute; left: -2px; top: -20px; background: #3d528f; color: #fff; font: 600 11px/18px system-ui; padding: 0 6px; border-radius: 3px; }
        .wac-auto { position: absolute; box-sizing: border-box; border: 1.5px dashed #94a3b8; pointer-events: none; }
        .wac-list { display: flex; gap: 6px; flex-wrap: wrap; font-size: .82rem; }
        .wac-list .wac-chip { display: inline-flex; align-items: center; gap: 6px; padding: 2px 4px 2px 10px; border-radius: 999px; background: var(--color-bg-subtle, #f1f5f9); }
        .wac-list .wac-chip button { border: 0; background: none; cursor: pointer; font-size: 15px; line-height: 1; color: #64748b; }
        .wac-hint { margin: 0; color: #64748b; font-size: .8rem; }
        .wac-rows { display: flex; flex-direction: column; gap: 6px; }
        .wac-row { display: grid; grid-template-columns: 160px 1fr auto auto; gap: 10px; align-items: center; padding: 6px 0; border-bottom: 1px solid var(--color-border-light, rgba(0,0,0,.06)); font-size: .86rem; }
        .wac-row .wac-slot { font-weight: 600; color: #3d528f; }
        .wac-row .wac-state { color: #64748b; font-size: .8rem; white-space: nowrap; }
    `;
    document.head.appendChild(st);
}

function openBox(html, cls = '') {
    ensureStyles();
    const box = document.createElement('div');
    box.className = `mm-modal absence-modal ${cls}`;
    box.innerHTML = html;
    document.body.appendChild(box);
    modalManager.open(box, { closeOnBackdrop: false, closeOnEsc: false });
    const close = () => { try { modalManager.close(box); } catch { /* zu */ } box.remove(); };
    box.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } });
    box.querySelectorAll('[data-x]').forEach(b => b.addEventListener('click', close));
    return { box, close };
}

const stateText = (j) => j?.none ? 'No notation (title only)' : !j?.pages?.length ? 'No melody file' : j.kind !== 'pdf' ? 'Image file (whole)' : j.cropped ? `Excerpt: ${j.pages.length} frame${j.pages.length === 1 ? '' : 's'}` : 'Whole page';

/** Liste der Gemeindegesänge dieser Feier mit Stand und „Set excerpt". */
export async function openExcerptList(ctx) {
    const pieces = (await worshipAidPieces(ctx)).filter(p => isCongregational(p.work));
    const { box } = openBox(`<div class="abs-head"><div><div class="abs-eyebrow">Worship Aid</div><div class="abs-title">Notation excerpts</div></div>
            <button type="button" class="abs-close" data-x>&times;</button></div>
        <div class="abs-body">
            <p class="wac-hint">Set the lines the congregation sings for each piece. Without an excerpt the whole melody page goes into the worship aid. “No notation” prints only the title line. Both belong to the piece, so they apply at every funeral.</p>
            <div class="wac-rows">${pieces.length ? pieces.map((p, i) => `<div class="wac-row" data-i="${i}">
                <span class="wac-slot">${esc(p.label)}</span><span>${esc(p.title)}</span>
                <span class="wac-state">…</span>
                <span style="display:flex;gap:6px;"><button type="button" class="btn btn-secondary btn-sm" data-crop="${i}" disabled>✂ Set excerpt</button>
                <button type="button" class="btn btn-ghost btn-sm" data-none="${i}" disabled>No notation</button>
                <button type="button" class="btn btn-ghost btn-sm" data-verses="${i}">Verses</button></span></div>`).join('')
                : '<p class="wac-hint">No congregational pieces selected.</p>'}</div>
        </div>
        <div class="abs-foot"><button type="button" class="btn btn-primary" data-x>Done</button></div>`, 'wac-modal');
    const states = [];
    const refresh = async (i) => {
        const row = box.querySelector(`.wac-row[data-i="${i}"]`);
        try {
            const j = states[i] = await info(pieces[i].id);
            row.querySelector('.wac-state').textContent = stateText(j);
            row.querySelector('[data-crop]').disabled = !(j.kind === 'pdf' && j.sizes?.length);
            const nb = row.querySelector('[data-none]');
            nb.disabled = false;
            nb.textContent = j.none ? 'Show notation' : 'No notation';
        } catch (e) { row.querySelector('.wac-state').textContent = 'Could not load'; logger.warn('[WorshipAidCropper] info', e); }
    };
    pieces.forEach((_, i) => refresh(i));
    box.addEventListener('click', async (e) => {
        const vb = e.target.closest('[data-verses]');
        if (vb) { await openVerses(pieces[Number(vb.dataset.verses)]); return; }
        const nb = e.target.closest('[data-none]');
        if (nb) {
            // „No notation" an/aus — beim Ausschalten gilt wieder die ganze Seite (Ausschnitt neu setzen)
            const i = Number(nb.dataset.none);
            nb.disabled = true;
            try {
                const val = states[i]?.none ? null : JSON.stringify({ mode: 'none' });
                if (!(await dataService.update('Works', pieces[i].id, { WorshipAidCrop: val }))) throw new Error('update failed');
                notify.success(val ? `${pieces[i].title}: title only, no notation` : `${pieces[i].title}: notation is printed`);
            } catch (err) { logger.error('[WorshipAidCropper] no-notation failed', err); notify.error('Could not save'); }
            refresh(i);
            return;
        }
        const b = e.target.closest('[data-crop]');
        if (!b) return;
        const i = Number(b.dataset.crop);
        if (await openCropper(pieces[i].id, pieces[i].title)) refresh(i);
    });
}

/** Strophen eines Stücks (Works.Verses): eine Strophe je Absatz, Leerzeile dazwischen. Das Heft druckt sie
 *  nummeriert unter einen Ausschnitt (z. B. nur Kehrvers). */
async function openVerses(piece) {
    const w = (dataService.get('Works') || []).find(x => String(x.id ?? x.WorksID ?? x.fields?.id) === String(piece.id)) || piece.work;
    const div = document.createElement('div');
    div.innerHTML = String(w?.Verses ?? w?.fields?.Verses ?? '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>/gi, '\n\n');
    const current = (div.textContent || '').replace(/\n{3,}/g, '\n\n').trim();
    const { box, close } = openBox(`<div class="abs-head"><div><div class="abs-eyebrow">Worship aid verses</div><div class="abs-title">${esc(piece.title)}</div></div>
            <button type="button" class="abs-close" data-x>&times;</button></div>
        <div class="abs-body">
            <p class="wac-hint">One verse per paragraph, an empty line between verses. They are printed numbered below the excerpt (not when the whole melody page is used). Put ℟ at the end of a verse for the response sign.</p>
            <textarea class="form-control" rows="14" data-v style="font-family:inherit;">${esc(current)}</textarea>
        </div>
        <div class="abs-foot"><button type="button" class="btn btn-secondary" data-x>Cancel</button><button type="button" class="btn btn-primary" data-save>Save</button></div>`, 'wac-modal');
    box.querySelector('[data-v]').focus();
    box.querySelector('[data-save]').addEventListener('click', async (e) => {
        const txt = box.querySelector('[data-v]').value.replace(/\r/g, '').trim();
        const html = txt ? txt.split(/\n\s*\n/).map(p => `<p>${esc(p.trim()).replace(/\n/g, '<br>')}</p>`).join('') : null;
        e.currentTarget.disabled = true;
        try {
            if (!(await dataService.update('Works', piece.id, { Verses: html }))) throw new Error('update failed');
            notify.success(txt ? 'Verses saved' : 'Verses removed');
            close();
        } catch (err) {
            logger.error('[WorshipAidCropper] verses save failed', err);
            notify.error('Could not save the verses');
            e.currentTarget.disabled = false;
        }
    });
}

/** Ausschnitt-Werkzeug für ein Werk. Resolves true nach dem Speichern. */
export async function openCropper(workId, title) {
    let j;
    try { j = await info(workId); } catch (e) { notify.error('Could not load the melody file'); return false; }
    if (j.kind !== 'pdf' || !j.sizes?.length) { notify.warning('This piece has no melody PDF.'); return false; }
    const rects = j.cropped ? j.pages.map(r => ({ ...r })) : [];
    let page = rects[0]?.page ?? j.auto?.[0]?.page ?? 0;
    const { box, close } = openBox(`<div class="abs-head"><div><div class="abs-eyebrow">Worship aid excerpt</div><div class="abs-title">${esc(title)}</div></div>
            <button type="button" class="abs-close" data-x>&times;</button></div>
        <div class="abs-body">
            <p class="wac-hint">Drag a frame around the lines the congregation sings. Drag an edge or corner to resize a frame, drag inside it to move it. Several frames are printed one below the other, in this order. The dashed line shows the whole page without margins (used when there is no frame).</p>
            ${j.sizes.length > 1 ? `<div class="wac-pages">${j.sizes.map((_, i) => `<button type="button" class="btn btn-secondary btn-sm" data-page="${i}">Page ${i + 1}</button>`).join('')}</div>` : ''}
            <div class="wac-stage"><img alt=""></div>
            <div class="wac-list"></div>
        </div>
        <div class="abs-foot"><button type="button" class="btn btn-secondary" data-clear>Whole page</button><span style="flex:1"></span>
            <button type="button" class="btn btn-secondary" data-x>Cancel</button><button type="button" class="btn btn-primary" data-save>Save</button></div>`, 'wac-modal');
    const stage = box.querySelector('.wac-stage');
    const img = stage.querySelector('img');
    const scale = () => j.sizes[page].w / (img.clientWidth || 1);   // pt je Bildschirm-Pixel

    const draw = () => {
        stage.querySelectorAll('.wac-rect, .wac-auto').forEach(el => el.remove());
        const k = 1 / scale();
        const put = (r, cls, label) => {
            const el = document.createElement('div');
            el.className = cls;
            Object.assign(el.style, { left: `${img.offsetLeft + r.l * k}px`, top: `${img.offsetTop + r.t * k}px`, width: `${r.w * k}px`, height: `${r.h * k}px` });
            if (label) el.innerHTML = `<span>${label}</span>`;
            stage.appendChild(el);
        };
        for (const a of j.auto || []) if (a.page === page) put(a, 'wac-auto');
        rects.forEach((r, i) => { if (r.page === page) put(r, 'wac-rect', String(i + 1)); });
        box.querySelectorAll('[data-page]').forEach(b => b.classList.toggle('active', Number(b.dataset.page) === page));
        box.querySelector('.wac-list').innerHTML = rects.length
            ? rects.map((r, i) => `<span class="wac-chip">${i + 1} · page ${r.page + 1}<button type="button" data-del="${i}" title="Remove frame">&times;</button></span>`).join('')
            : '<span class="wac-hint">No frame yet — the whole page is used.</span>';
    };
    const showPage = (p) => { page = p; img.onload = draw; img.src = api(workId, `&preview=${p}`); };
    showPage(page);
    window.addEventListener('resize', draw);

    // Rahmen ziehen, Kanten/Ecken anfassen, Rahmen verschieben — alles in pt der Melody-Seite.
    // Umrechnung über die sichtbare Bildgröße: so stimmt es auch mit dem App-Zoom (html.ui-zoom, CSS zoom).
    const toPt = (e) => {
        const b = img.getBoundingClientRect(), sz = j.sizes[page], k = sz.w / (b.width || 1);
        return { x: Math.max(0, Math.min(sz.w, (e.clientX - b.left) * k)), y: Math.max(0, Math.min(sz.h, (e.clientY - b.top) * k)), tol: 7 * k };
    };
    /** Was liegt unter dem Zeiger: Kanten eines Rahmens (l/r/t/b), Innenfläche (move) oder nichts. */
    const hit = (p) => {
        for (let i = rects.length - 1; i >= 0; i--) {
            const r = rects[i];
            if (r.page !== page) continue;
            const inX = p.x >= r.l - p.tol && p.x <= r.l + r.w + p.tol, inY = p.y >= r.t - p.tol && p.y <= r.t + r.h + p.tol;
            if (!inX || !inY) continue;
            const e = { l: Math.abs(p.x - r.l) <= p.tol, r: Math.abs(p.x - (r.l + r.w)) <= p.tol, t: Math.abs(p.y - r.t) <= p.tol, b: Math.abs(p.y - (r.t + r.h)) <= p.tol };
            if (e.l || e.r || e.t || e.b) return { r, edges: e };
            return { r, move: true };
        }
        return null;
    };
    const cursorFor = (h) => {
        if (!h) return 'crosshair';
        if (h.move) return 'move';
        const { l, r, t, b } = h.edges;
        if ((l && t) || (r && b)) return 'nwse-resize';
        if ((r && t) || (l && b)) return 'nesw-resize';
        return (l || r) ? 'ew-resize' : 'ns-resize';
    };
    const round = (v) => Math.round(v * 10) / 10;
    let drag = null;   // { r, mode: 'new' | 'move' | 'edges', start, orig, edges }
    stage.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        const p = toPt(e), h = hit(p);
        if (h) drag = { r: h.r, mode: h.move ? 'move' : 'edges', edges: h.edges, start: p, orig: { ...h.r } };
        else { const r = { page, l: p.x, t: p.y, w: 0, h: 0 }; rects.push(r); drag = { r, mode: 'new', start: p }; }
        stage.setPointerCapture(e.pointerId);
        e.preventDefault();
    });
    stage.addEventListener('pointermove', (e) => {
        const p = toPt(e);
        if (!drag) { stage.style.cursor = cursorFor(hit(p)); return; }
        const { r, start, orig } = drag, sz = j.sizes[page], MIN = 8;
        if (drag.mode === 'new') {
            r.l = Math.min(p.x, start.x); r.t = Math.min(p.y, start.y); r.w = Math.abs(p.x - start.x); r.h = Math.abs(p.y - start.y);
        } else if (drag.mode === 'move') {
            r.l = Math.max(0, Math.min(sz.w - orig.w, orig.l + p.x - start.x));
            r.t = Math.max(0, Math.min(sz.h - orig.h, orig.t + p.y - start.y));
        } else {
            const ed = drag.edges, right = orig.l + orig.w, bottom = orig.t + orig.h;
            if (ed.l) { r.l = Math.min(p.x, right - MIN); r.w = right - r.l; }
            if (ed.r) { r.w = Math.max(MIN, p.x - orig.l); }
            if (ed.t) { r.t = Math.min(p.y, bottom - MIN); r.h = bottom - r.t; }
            if (ed.b) { r.h = Math.max(MIN, p.y - orig.t); }
        }
        draw();
    });
    const endDrag = () => {
        if (!drag) return;
        const { r } = drag;
        if (drag.mode === 'new' && (r.w < 8 || r.h < 8)) rects.splice(rects.indexOf(r), 1);   // nur geklickt
        Object.assign(r, { l: round(r.l), t: round(r.t), w: round(r.w), h: round(r.h) });
        drag = null;
        draw();
    };
    stage.addEventListener('pointerup', endDrag);
    stage.addEventListener('pointercancel', endDrag);

    return new Promise((resolve) => {
        const finish = (v) => { window.removeEventListener('resize', draw); close(); resolve(v); };
        box.querySelectorAll('[data-x]').forEach(b => b.addEventListener('click', () => finish(false)));
        box.addEventListener('click', async (e) => {
            const pg = e.target.closest('[data-page]');
            if (pg) { showPage(Number(pg.dataset.page)); return; }
            const del = e.target.closest('[data-del]');
            if (del) { rects.splice(Number(del.dataset.del), 1); draw(); return; }
            if (e.target.closest('[data-clear]')) { rects.length = 0; draw(); return; }
            const save = e.target.closest('[data-save]');
            if (!save) return;
            save.disabled = true;
            try {
                const val = rects.length ? JSON.stringify({ fileId: j.fileId, rects }) : null;
                if (!(await dataService.update('Works', workId, { WorshipAidCrop: val }))) throw new Error('update failed');
                notify.success(rects.length ? `Excerpt saved (${rects.length} frame${rects.length === 1 ? '' : 's'})` : 'Whole page will be used');
                finish(true);
            } catch (err) {
                logger.error('[WorshipAidCropper] save failed', err);
                notify.error('Could not save the excerpt');
                save.disabled = false;
            }
        });
    });
}
