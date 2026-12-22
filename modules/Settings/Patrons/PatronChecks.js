/**
 * modules/Settings/Patrons/PatronChecks.js — Patrons → Checks (13.11.2026).
 * Gescannte Spendenschecks (PDF, oft mehrere je Seite) hochladen; die KI liest je Seite Name(n), Adresse, Datum, Betrag,
 * Memo und Check-Nummer (api/patron-checks.php). Links die Seite, rechts die erkannten Checks: Patron-Vorschläge (auch bei
 * Tippfehlern, gleiche Adresse), korrigieren, als Spende übernehmen oder überspringen. Eine Person kann viele Checks haben.
 */
import { notify } from '/src/core/notifications.js';
import { escapeHtml as esc } from '/src/core/utils.js';

const API = '/api/patron-checks.php';
const st = { scans: [], scan: null, items: [], purposes: {}, patrons: [], page: 1, reading: false, box: null, openPatron: null };

async function get(qs) { const r = await fetch(`${API}?${qs}`, { credentials: 'same-origin' }); const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`); return d; }
async function post(body) { const r = await fetch(API, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`); return d; }
const money = (n) => (n == null || n === '' ? '' : '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: Number(n) % 1 ? 2 : 0 }));

const CSS = `
.pck-bar { display:flex; flex-wrap:wrap; gap:10px; align-items:center; margin-bottom:12px; }
.pck-bar .pck-progress { font-size:13px; color:#475569; }
.pck-main { display:grid; grid-template-columns: minmax(0,1.1fr) minmax(0,1fr); gap:16px; align-items:start; }
.pck-left { position:sticky; top:8px; }
.pck-img { width:100%; border:1px solid #e2e8f0; border-radius:8px; background:#fff; min-height:300px; }
.pck-nav { display:flex; align-items:center; justify-content:space-between; margin:6px 0; font-size:13px; color:#475569; }
.pck-nav button { padding:2px 10px; }
.pck-card { border:1px solid #e2e8f0; border-radius:10px; padding:10px 12px; margin-bottom:10px; background:#fff; }
.pck-card.is-imported { background:#f0fdf4; border-color:#bbf7d0; }
.pck-card.is-skipped { opacity:.55; }
.pck-card:has(.pck-warn) { border-color:#fcd34d; }
.pck-names { font-weight:600; white-space:pre-line; }
.pck-addr { font-size:12px; color:#64748b; margin-bottom:6px; }
.pck-grid { display:grid; grid-template-columns: minmax(150px,1.2fr) minmax(110px,1fr) minmax(90px,.8fr) minmax(140px,1.4fr); gap:6px; margin:6px 0; }
.pck-grid label { display:flex; flex-direction:column; font-size:11px; color:#64748b; gap:2px; }
.pck-match { font-size:13px; margin:6px 0; display:flex; flex-direction:column; gap:3px; }
.pck-match label { display:flex; gap:6px; align-items:center; }
.pck-why { font-size:11px; color:#64748b; }
.pck-actions { display:flex; gap:8px; align-items:center; flex-wrap:wrap; }
.pck-warn { color:#b45309; font-size:12px; font-weight:600; }
.pck-ok { color:#047857; font-size:12px; font-weight:600; }
.pck-empty { color:#64748b; padding:20px; text-align:center; }
@media (max-width: 900px) { .pck-main { grid-template-columns: 1fr; } .pck-left { position:static; } }
`;

export async function renderChecks(box, { openPatron } = {}) {
    st.box = box; st.openPatron = openPatron;
    if (!document.getElementById('pck-style')) { const s = document.createElement('style'); s.id = 'pck-style'; s.textContent = CSS; document.head.appendChild(s); }
    box.innerHTML = `
        <div class="card" style="padding:14px;">
            <div class="pck-bar">
                <label class="btn btn-primary" style="cursor:pointer;">⬆ Upload scanned checks (PDF)<input type="file" accept="application/pdf,.pdf" data-upload hidden></label>
                <select class="field-select" data-scan></select>
                <button type="button" class="btn btn-secondary" data-readall title="Read every page not read yet">🤖 Read all pages</button>
                <span class="pck-progress" data-progress></span>
            </div>
            <div data-body><div class="pck-empty">Loading…</div></div>
        </div>`;
    box.querySelector('[data-upload]').addEventListener('change', onUpload);
    box.querySelector('[data-scan]').addEventListener('change', (e) => openScan(Number(e.target.value)));
    box.querySelector('[data-readall]').addEventListener('click', () => readAll());
    box.addEventListener('click', onClick);
    box.addEventListener('change', onChange);
    await loadScans();
    if (st.scans.length) await openScan(st.scan?.id && st.scans.some(s => s.id == st.scan.id) ? st.scan.id : st.scans[0].id);
    else box.querySelector('[data-body]').innerHTML = '<div class="pck-empty">Upload a PDF with scanned checks. The AI reads every check (name, address, date, amount, memo, check number); you confirm each one before it becomes a gift.</div>';
}

async function loadScans() {
    const d = await get('action=scans');
    st.scans = d.scans || []; st.purposes = d.purposes || {};
    const sel = st.box.querySelector('[data-scan]');
    sel.innerHTML = st.scans.map(s => `<option value="${s.id}">${esc(s.OrigName || s.FileName)} · ${s.Pages} p. · ${Number(s.imported_n || 0)}/${Number(s.items_n || 0)} imported${Number(s.pages_read || 0) < s.Pages ? ` · ${s.pages_read}/${s.Pages} pages read` : ''}</option>`).join('') || '<option value="">No scans yet</option>';
    if (st.scan) sel.value = st.scan.id;
}

async function openScan(id) {
    if (!id) return;
    const d = await get(`action=items&scan=${id}`);
    st.scan = d.scan; st.items = d.items || []; st.purposes = d.purposes || st.purposes; st.patrons = d.patrons || [];
    if (st.page > st.scan.Pages) st.page = 1;
    st.box.querySelector('[data-scan]').value = id;
    draw();
}

async function onUpload(e) {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    const fd = new FormData(); fd.append('action', 'upload'); fd.append('file', f);
    progress(`Uploading ${f.name}…`);
    try {
        const r = await fetch(API, { method: 'POST', credentials: 'same-origin', body: fd });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
        st.scan = d.scan; st.page = 1;
        if (d.duplicateFile) notify.warning(`This file was uploaded before (${d.scan.OrigName || d.scan.FileName}) — opened the existing scan instead.`, 8000);
        await loadScans(); await openScan(d.scan.id);
        readAll();
    } catch (err) { notify.error(err.message); progress(''); }
}

function progress(t) { const p = st.box.querySelector('[data-progress]'); if (p) p.textContent = t; }

async function readAll(force = false) {
    if (st.reading || !st.scan) return;
    st.reading = true;
    const read = new Set(st.items.map(i => Number(i.Page)));
    try {
        for (let p = 1; p <= st.scan.Pages; p++) {
            if (!force && read.has(p)) continue;
            progress(`🤖 Reading page ${p} of ${st.scan.Pages}…`);
            try { await post({ action: 'analyze', scan: st.scan.id, page: p, force }); } catch (err) { notify.error(`Page ${p}: ${err.message}`); }
            if (p === st.page || p % 3 === 0) await openScan(st.scan.id);
        }
        await openScan(st.scan.id); await loadScans();
        progress('All pages read.');
    } finally { st.reading = false; }
}

function draw() {
    const body = st.box.querySelector('[data-body]');
    const s = st.scan, pg = st.page;
    const onPage = st.items.filter(i => Number(i.Page) === pg);
    const counts = { open: st.items.filter(i => i.Status === 'open').length, imported: st.items.filter(i => i.Status === 'imported').length, skipped: st.items.filter(i => i.Status === 'skipped').length };
    const pagesWithOpen = [...new Set(st.items.filter(i => i.Status === 'open').map(i => Number(i.Page)))].sort((a, b) => a - b);
    const nextOpen = pagesWithOpen.find(p => p > pg) ?? pagesWithOpen[0];
    body.innerHTML = `
        <div class="pck-main">
            <div class="pck-left">
                <div class="pck-nav"><button type="button" class="btn btn-secondary" data-pg="-1" ${pg <= 1 ? 'disabled' : ''}>‹</button>
                    <span>Page ${pg} of ${s.Pages}</span>
                    <button type="button" class="btn btn-secondary" data-pg="1" ${pg >= s.Pages ? 'disabled' : ''}>›</button></div>
                <a href="${API}?action=page&scan=${s.id}&page=${pg}" target="_blank" rel="noopener" title="Open the page large"><img class="pck-img" src="${API}?action=page&scan=${s.id}&page=${pg}" alt="Page ${pg}"></a>
            </div>
            <div>
                <div class="pck-nav"><span>${counts.imported} imported · ${counts.open} open · ${counts.skipped} skipped</span>
                    <span>${nextOpen && nextOpen !== pg ? `<button type="button" class="btn btn-secondary" data-goto="${nextOpen}">Next open → p. ${nextOpen}</button>` : ''}
                    <button type="button" class="btn btn-secondary" data-reread title="Read this page again with AI (imported checks stay)">🤖 Read again</button></span></div>
                ${onPage.length ? onPage.map(card).join('') : `<div class="pck-empty">${st.items.some(i => Number(i.Page) === pg) ? '' : 'Not read yet — click “Read all pages” or “Read again”.'}</div>`}
            </div>
        </div>`;
}

function card(i) {
    const purposeOpts = Object.entries(st.purposes).map(([k, l]) => `<option value="${k}" ${k === i.Purpose ? 'selected' : ''}>${esc(l)}</option>`).join('');
    const done = i.Status === 'imported';
    const names = String(i.PayerNames || '');
    const cands = i.candidates || [];
    const chosen = i.PatronID ? String(i.PatronID) : (cands.length ? '' : 'new');
    const inCands = cands.some(c => String(c.id) === chosen);
    const match = done
        ? `<div class="pck-ok">✓ Imported as a gift of ${esc(i.PatronName || '')} <button type="button" class="pat-link" data-openp="${i.PatronID}">open</button></div>`
        : `<div class="pck-match">
            ${cands.map(c => `<label><input type="radio" name="m${i.id}" data-match="${i.id}" value="${c.id}" ${String(c.id) === chosen ? 'checked' : ''}> <strong>${esc(c.name)}</strong>${c.household ? ` · 🏠 ${esc(c.household)}` : ''}${c.city ? ` · ${esc(c.city)}` : ''} <span class="pck-why">${esc(c.why)} (${Math.round(Math.min(c.score, 1) * 100)}%)</span></label>`).join('')}
            ${i.PatronID && !inCands ? `<label><input type="radio" name="m${i.id}" data-match="${i.id}" value="${i.PatronID}" checked> <strong>${esc(i.PatronName || '')}</strong> <span class="pck-why">chosen by hand</span></label>` : ''}
            <label><input type="radio" name="m${i.id}" data-match="${i.id}" value="other"> Someone else: <input type="text" class="field-input" list="pckPatrons" data-pick="${i.id}" placeholder="type a name…" style="flex:1;min-width:160px;"></label>
            <label><input type="radio" name="m${i.id}" data-match="${i.id}" value="new" ${chosen === 'new' && !i.PatronID ? 'checked' : ''}> New patron: ${esc(names.split('\n').join(' & '))}</label>
           </div>`;
    return `<div class="pck-card ${done ? 'is-imported' : i.Status === 'skipped' ? 'is-skipped' : ''}" data-item="${i.id}">
        <div class="pck-names">${esc(names) || '<span class="pck-warn">No name read</span>'}</div>
        <div class="pck-addr">${esc(i.Address || '')}${i.Bank ? ` · ${esc(i.Bank)}` : ''}${i.Payee ? ` · to: ${esc(i.Payee)}` : ''}</div>
        <div class="pck-grid">
            <label>Date<input type="date" class="field-input" data-f="CheckDate" value="${esc(i.CheckDate || '')}" ${done ? 'disabled' : ''}></label>
            <label>Amount<input type="number" step="0.01" class="field-input" data-f="Amount" value="${esc(i.Amount ?? '')}" ${done ? 'disabled' : ''}></label>
            <label>Check #<input type="text" class="field-input" data-f="CheckNo" value="${esc(i.CheckNo || '')}" ${done ? 'disabled' : ''}></label>
            <label>Purpose<select class="field-select" data-f="Purpose" ${done ? 'disabled' : ''}>${purposeOpts}</select></label>
        </div>
        <label style="display:flex;flex-direction:column;font-size:11px;color:#64748b;gap:2px;">Memo<input type="text" class="field-input" data-f="Memo" value="${esc(i.Memo || '')}" ${done ? 'disabled' : ''}></label>
        ${match}
        ${i.duplicateText && !done ? `<div class="pck-warn">⚠ Possible duplicate: ${esc(i.duplicateText)}${i.Status === 'open' ? ` <button type="button" class="pat-link" data-skip="${i.id}" data-val="1">Skip as duplicate</button>` : ''}</div>` : ''}
        ${done ? '' : `<div class="pck-actions">
            <button type="button" class="btn btn-primary" data-import="${i.id}">✓ Save gift ${money(i.Amount)}</button>
            <button type="button" class="btn btn-secondary" data-skip="${i.id}" data-val="${i.Status === 'skipped' ? 0 : 1}">${i.Status === 'skipped' ? 'Undo skip' : 'Skip'}</button>
        </div>`}
        <datalist id="pckPatrons">${st.patrons.map(p => `<option value="${esc(p.name)} · #${p.id}">${esc(p.city || '')}</option>`).join('')}</datalist>
    </div>`;
}

async function onClick(e) {
    const t = e.target;
    const pg = t.closest('[data-pg]')?.dataset.pg;
    if (pg) { st.page = Math.min(Math.max(1, st.page + Number(pg)), st.scan.Pages); draw(); return; }
    const go = t.closest('[data-goto]')?.dataset.goto;
    if (go) { st.page = Number(go); draw(); return; }
    if (t.closest('[data-reread]')) {
        progress(`🤖 Reading page ${st.page} again…`);
        try { await post({ action: 'analyze', scan: st.scan.id, page: st.page, force: true }); await openScan(st.scan.id); progress(''); } catch (err) { notify.error(err.message); }
        return;
    }
    const op = t.closest('[data-openp]')?.dataset.openp;
    if (op) { st.openPatron?.(Number(op)); return; }
    const imp = t.closest('[data-import]')?.dataset.import;
    if (imp) {
        const it = st.items.find(x => String(x.id) === imp);
        const choice = st.box.querySelector(`input[name="m${imp}"]:checked`)?.value || '';
        if (!choice || choice === 'other') { notify.warning('Choose the patron (or “New patron”) first'); return; }
        if (it?.duplicateText && !confirm(`Possible duplicate:\n${it.duplicateText}\n\nSave it anyway?`)) return;
        try {
            if (choice !== 'new' && String(it.PatronID || '') !== choice) await post({ action: 'item_save', id: Number(imp), fields: { PatronID: Number(choice) } });
            if (choice === 'new' && it.PatronID) await post({ action: 'item_save', id: Number(imp), fields: { PatronID: 0 } });
            await post({ action: 'item_import', id: Number(imp), newPatron: choice === 'new' });
            notify.success('Gift saved');
            await openScan(st.scan.id); loadScans();
            nextIfPageDone();
        } catch (err) { notify.error(err.message); }
        return;
    }
    const sk = t.closest('[data-skip]');
    if (sk) { try { await post({ action: 'item_skip', id: Number(sk.dataset.skip), skip: sk.dataset.val === '1' }); await openScan(st.scan.id); if (sk.dataset.val === '1') nextIfPageDone(); } catch (err) { notify.error(err.message); } }
}

/** Seite fertig (kein offener Check mehr)? Dann gleich zur nächsten Seite mit offenen Checks, sonst zur nächsten Seite. */
function nextIfPageDone() {
    if (st.items.some(i => Number(i.Page) === st.page && i.Status === 'open')) return;
    const open = [...new Set(st.items.filter(i => i.Status === 'open').map(i => Number(i.Page)))].sort((a, b) => a - b);
    const next = open.find(p => p > st.page) ?? open[0] ?? (st.page < st.scan.Pages ? st.page + 1 : null);
    if (next && next !== st.page) { st.page = next; draw(); }
}

async function onChange(e) {
    const t = e.target;
    const card = t.closest('[data-item]');
    if (!card) return;
    const id = Number(card.dataset.item);
    if (t.dataset.f) {
        try { await post({ action: 'item_save', id, fields: { [t.dataset.f]: t.value } }); const it = st.items.find(x => x.id == id); if (it) it[t.dataset.f] = t.value; } catch (err) { notify.error(err.message); }
        return;
    }
    if (t.dataset.pick) {
        const m = /#(\d+)\s*$/.exec(t.value);
        if (!m) return;
        try { await post({ action: 'item_save', id, fields: { PatronID: Number(m[1]) } }); await openScan(st.scan.id); } catch (err) { notify.error(err.message); }
        return;
    }
    if (t.dataset.match && t.value !== 'other' && t.value !== 'new') {
        try { await post({ action: 'item_save', id, fields: { PatronID: Number(t.value) } }); const it = st.items.find(x => x.id == id); if (it) it.PatronID = t.value; } catch (err) { notify.error(err.message); }
    }
}
