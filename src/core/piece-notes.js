/**
 * src/core/piece-notes.js — Musiker-Anweisungen eines Dienstes als eine Tabelle (13.12.2026), Server: api/service-piece-notes.php.
 * Aufruf aus dem Instrumente-Bereich des Anwesenheitsfensters (modale/EnsembleModal.js, Knopf „📝 Instructions for musicians“).
 * Oben allgemeine Hinweise, darunter je Stück Zeilen: für wen (alle Musiker, Organist, Cantor, Choir, Instrument), optional ein
 * Blatt (ersetzt bei Instrumentalisten die Stimme, bei Organist/Cantor/Choir kommt es dazu) und ein Hinweis.
 * Wirkt beim nächsten „Generate PDFs“ (Deckblatt/Infoblatt + grüner Kasten auf den Noten, api/service-piece-notes-lib.php).
 */
import { authService } from '/src/core/auth-service.js';
import { notify } from '/src/core/notifications.js';
import { escapeHtml } from '/src/core/utils.js';

const API = '/api/service-piece-notes.php';
const esc = (v) => escapeHtml(v == null ? '' : String(v));
async function post(body) {
    const r = await fetch(API, { method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': authService.getCsrfToken?.() || '' }, body: JSON.stringify(body) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || d.error) throw new Error(d.error || `HTTP ${r.status}`);
    return d;
}

/** Anzahl gespeicherter Zeilen eines Dienstes (für die Knopf-Beschriftung); 0 bei Fehler. */
export async function countPieceNotes(serviceId) {
    try { return ((await post({ action: 'list', serviceId })).rows || []).length; } catch { return 0; }
}

const STYLE_ID = 'piece-notes-style';
function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const st = document.createElement('style');
    st.id = STYLE_ID;
    st.textContent = `
        .pn-back { position: fixed; inset: 0; background: rgba(15,23,42,.35); z-index: 100000; display: flex; align-items: center; justify-content: center; }
        .pn-box { background: #fff; border-radius: 12px; box-shadow: 0 20px 50px rgba(0,0,0,.25); width: min(1120px, 96vw); height: min(860px, 92vh); display: flex; flex-direction: column; font-size: 13px; }
        .pn-head { padding: 14px 18px 10px; border-bottom: 1px solid #e2e8f0; }
        .pn-head h3 { margin: 0; font-size: 17px; color: #14532d; }
        .pn-head p { margin: 4px 0 0; color: #64748b; font-size: 12px; }
        .pn-body { padding: 0 18px 10px; overflow: auto; flex: 1; }
        .pn-body[hidden] { display: none; }
        .pn-tabs { display: flex; gap: 4px; padding: 8px 18px 0; border-bottom: 1px solid #e2e8f0; }
        .pn-tabs button { font: inherit; font-size: 13px; padding: 6px 14px; border: 1px solid #e2e8f0; border-bottom: none; border-radius: 8px 8px 0 0; background: #f8fafc; color: #475569; cursor: pointer; margin-bottom: -1px; }
        .pn-tabs button.on { background: #fff; color: #14532d; font-weight: 600; border-color: #cbd5e1; }
        .pn-tabs .pn-tabn { margin-left: 6px; font-size: 11px; color: #166534; }
        .pn-prehint { margin: 8px 0 4px; padding: 6px 10px; background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 8px; color: #1e3a8a; font-size: 12px; }
        .pn-piece { display: grid; grid-template-columns: 230px minmax(0, 1fr); gap: 12px; padding: 4px 0; border-bottom: 1px solid #f1f5f9; }
        .pn-piece.pn-has { background: linear-gradient(90deg, #f0fdf4 0, #f0fdf4 230px, transparent 230px); }
        .pn-piece.pn-gen { border-bottom: 2px solid #e2e8f0; }
        .pn-title { padding: 2px 8px; min-width: 0; line-height: 1.25; }
        .pn-title .pn-sec { font-size: 11px; color: #64748b; text-transform: uppercase; letter-spacing: .03em; }
        .pn-title .pn-name { font-weight: 600; color: #0f172a; }
        .pn-title .pn-comp { font-size: 11px; color: #94a3b8; }
        .pn-title .pn-name .pn-comp { display: inline; margin-left: 6px; font-weight: 400; }
        .pn-piece > div:last-child { padding-top: 2px; }
        .pn-tools select { max-width: 200px; }
        .pn-line { display: grid; grid-template-columns: 160px 210px minmax(0, 1fr) 92px 26px; gap: 6px; align-items: center; margin-bottom: 6px; }
        .pn-gen .pn-line { grid-template-columns: 160px minmax(0, 1fr) 92px 26px; }
        .pn-line .pn-fs { display: flex; align-items: center; gap: 4px; font-size: 12px; color: #166534; white-space: nowrap; cursor: pointer; }
        .pn-line .pn-fs[hidden] { display: flex; visibility: hidden; }
        .pn-line .pn-fs input { margin: 0; }
        .pn-line { align-items: start; }
        .pn-line textarea { resize: none; overflow: hidden; line-height: 1.35; min-height: 28px; display: block; }
        .pn-line .pn-fs, .pn-line .pn-del { margin-top: 5px; }
        .pn-line select, .pn-line input, .pn-line textarea { font: inherit; font-size: 13px; padding: 4px 6px; border: 1px solid #cbd5e1; border-radius: 6px; min-width: 0; background: #fff; }
        .pn-line .pn-del { border: none; background: none; color: #94a3b8; cursor: pointer; font-size: 15px; }
        .pn-line .pn-del:hover { color: #dc2626; }
        .pn-tools { display: flex; gap: 6px; align-items: center; }
        .pn-tools button, .pn-tools select { flex: 0 0 auto; width: auto; height: auto; min-height: 0; white-space: nowrap; border: 1px solid #bbf7d0; background: #f0fdf4; color: #166534; border-radius: 999px; padding: 2px 10px; font: inherit; font-size: 12px; line-height: 18px; cursor: pointer; }
        /* „No instruments“ nur bei Stücken ohne Instrumentalstimmen und ohne Zeilen (15.12.2026) */
        .pn-tac { display: none; }
        .pn-piece.pn-noparts:not(.pn-any):not(.pn-tacet) .pn-tac { display: inline-block; }
        .pn-tac { margin-top: 3px; border: 1px solid #e2e8f0; background: #fff; color: #64748b; border-radius: 999px; padding: 0 8px; font: inherit; font-size: 11px; line-height: 18px; cursor: pointer; }
        .pn-tac:hover { border-color: #94a3b8; color: #334155; }
        .pn-tacbox { display: none; align-items: center; gap: 10px; color: #64748b; font-size: 12px; padding: 4px 0; }
        .pn-tacbox label { display: flex; align-items: center; gap: 4px; cursor: pointer; color: #334155; }
        .pn-tacbox button { border: 1px solid #cbd5e1; background: #fff; border-radius: 999px; padding: 0 10px; font: inherit; font-size: 12px; line-height: 20px; cursor: pointer; }
        .pn-piece.pn-tacet { background: #f8fafc; }
        .pn-piece.pn-tacet .pn-name { color: #64748b; }
        .pn-piece.pn-tacet .pn-lines, .pn-piece.pn-tacet .pn-tools, .pn-piece.pn-tacet .pn-tac, .pn-piece.pn-tacet .pn-nopart { display: none; }
        .pn-piece.pn-tacet .pn-tacbox { display: flex; }
        .pn-nopart { color: #94a3b8; font-size: 12px; }
        .pn-piece.pn-noparts:not(.pn-has) .pn-name { color: #64748b; }
        /* „Piano instead of organ“ (15.12.2026): Stück fehlt in der Organisten-/Orgel-Mappe */
        .pn-noorgan { display: none; border: 1px solid #e2e8f0; background: #f8fafc; color: #64748b; border-radius: 999px; padding: 2px 10px; font-size: 12px; line-height: 18px; white-space: nowrap; }
        .pn-noorgan button { border: 0; background: none; color: #94a3b8; cursor: pointer; padding: 0 0 0 4px; font: inherit; }
        .pn-piece.pn-noorg:not(.pn-tacet) .pn-noorgan { display: inline-block; }
        .pn-piece.pn-has .pn-nopart { display: none; }
        .pn-foot { display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 10px 18px 14px; border-top: 1px solid #e2e8f0; }
        .pn-foot .pn-hint { color: #64748b; font-size: 12px; }
        .pn-foot button { font: inherit; padding: 6px 14px; border-radius: 8px; cursor: pointer; border: 1px solid #cbd5e1; background: #fff; margin-left: 6px; }
        .pn-foot .pn-save { background: #166534; border-color: #166534; color: #fff; }
    `;
    document.head.appendChild(st);
}

/**
 * Tabelle öffnen. pieces = [{worksId, section}] in Reihenfolge des Dienstes. onSaved(count) nach dem Speichern.
 * Pre-Music (17.12.2026): Hat die Messe ein Konzert direkt davor (wsPreMusicConcert), stehen dessen Stücke im eigenen Reiter.
 * Gespeichert wird dort beim Konzert, die Plätze (für wen) kommen aber von der Messe — dort sitzen die Musiker.
 */
export async function openPieceNotes({ serviceId, pieces = [], title = '', onSaved = () => {} }) {
    ensureStyle();
    let pre = null;
    try { pre = (await post({ action: 'pre_music', serviceId })).preMusic || null; } catch { pre = null; }
    const panes = [{ serviceId, pieces, label: 'Mass', genSec: 'Whole service' }];
    // Pre-Music zuerst — chronologisch kommt das Konzert vor der Messe (17.12.2026)
    if (pre && pre.pieces?.length) panes.unshift({ serviceId: pre.id, seatServiceId: serviceId, pieces: pre.pieces, label: 'Pre-Music' + (pre.time ? ' · ' + pre.time : ''), genSec: 'Whole concert', pre });
    try {
        for (const pn of panes) {
            const seen = new Set();
            pn.pieces = pn.pieces.filter(p => p.worksId > 0 && !seen.has(p.worksId) && seen.add(p.worksId));
            pn.data = await post({ action: 'list', serviceId: pn.serviceId, seatServiceId: pn.seatServiceId || 0, worksIds: pn.pieces.map(p => p.worksId) });
            // Stücke, die Zeilen haben, aber nicht mehr im Dienst stehen, trotzdem zeigen (sonst gingen sie beim Speichern verloren)
            for (const r of pn.data.rows || []) if (r.worksId > 0 && !seen.has(r.worksId)) { seen.add(r.worksId); pn.pieces.push({ worksId: r.worksId, section: 'No longer in this service' }); }
        }
    } catch (e) { notify.error(e.message); return; }

    const back = document.createElement('div');
    back.className = 'pn-back';
    const tabsHtml = panes.length > 1 ? `<div class="pn-tabs">${panes.map((pn, i) => `<button type="button" data-tab="${i}" class="${i ? '' : 'on'}">${esc(pn.label)}<span class="pn-tabn"></span></button>`).join('')}</div>` : '';
    back.innerHTML = `<div class="pn-box" role="dialog" aria-modal="true">
        <div class="pn-head"><h3>📝 Instructions for musicians${title ? ' — ' + esc(title) : ''}</h3>
            <p>Sheet: replaces that instrument’s part (for Organist, Cantor and Choir it is added). Note: on the cover / info sheet and as a green box on the music. ＋ Full score (Organist lines): the organist also gets the full score — in “General” for every piece. 🚫 No instruments: spoken / chanted, nobody gets music for it.</p></div>
        ${tabsHtml}
        ${panes.map((pn, i) => `<div class="pn-body" data-pane="${i}" ${i ? 'hidden' : ''}></div>`).join('')}
        <div class="pn-foot"><span class="pn-hint">Takes effect with the next “Generate PDFs”.</span><span><button type="button" class="pn-cancel">Cancel</button><button type="button" class="pn-save">Save</button></span></div>
    </div>`;
    back.querySelectorAll('.pn-tabs [data-tab]').forEach(b => b.onclick = () => {
        back.querySelectorAll('.pn-tabs [data-tab]').forEach(x => x.classList.toggle('on', x === b));
        back.querySelectorAll('.pn-body').forEach(x => { x.hidden = x.dataset.pane !== b.dataset.tab; });
        growAll();
    });
    // Hinweisfelder an den Text anpassen — nur sichtbare (ein verborgener Reiter hat keine Höhe; beim Umschalten erneut)
    const growAll = () => back.querySelectorAll('.pn-body:not([hidden]) textarea[data-f="note"]').forEach(t => { t.style.height = 'auto'; t.style.height = Math.max(28, t.scrollHeight + 2) + 'px'; });
    panes.forEach((pn, i) => { pn.el = back.querySelector(`.pn-body[data-pane="${i}"]`); setupPane(pn); });
    // Reiter-Beschriftung: Anzahl Stücke mit Anweisungen
    const countTabs = () => panes.forEach((pn, i) => { const n = pn.el.querySelectorAll('.pn-piece.pn-has').length; const s = back.querySelector(`.pn-tabs [data-tab="${i}"] .pn-tabn`); if (s) s.textContent = n ? `● ${n}` : ''; });
    back.addEventListener('input', countTabs); back.addEventListener('change', countTabs); back.addEventListener('click', () => setTimeout(countTabs));
    countTabs();

    function setupPane(pn) {
        const { pieces } = pn;
        const paneEl = pn.el;
        const targets = pn.data.targets || { special: [], seats: [], instruments: [] };
        const works = pn.data.works || {};
        const rows = pn.data.rows || [];
        const targetOptions = (cur) => {
            const opt = (v, l) => `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${esc(l)}</option>`;
            const used = new Set(['', ...targets.special]);
            let h = opt('', 'All musicians') + targets.special.map(t => opt(t, t)).join('');
            const booked = targets.seats.filter(s => !used.has(s)); booked.forEach(s => used.add(s));
            if (booked.length) h += `<optgroup label="Booked at this service">${booked.map(s => opt(s, s)).join('')}</optgroup>`;
            // Nur gebuchte Plätze (15.12.2026) — nicht mehr die ganze Instrumentenliste
            if (cur && !used.has(cur)) h += opt(cur, cur);
            return h;
        };
        const filesOf = (wid) => works[wid]?.files || [];
        const fileLabel = (f) => [f.type, f.instrument].filter(Boolean).join(' · ') || f.name;
        const fileOptions = (wid, cur) => `<option value="0">— no sheet (note only) —</option><option value="-1" ${cur === -1 ? 'selected' : ''}>🚫 tacet — plays nothing in this piece</option>` + filesOf(wid).map(f => `<option value="${f.id}" ${f.id === cur ? 'selected' : ''} title="${esc(f.name)}">${esc(fileLabel(f))}</option>`).join('');
        const choirSheet = (wid) => { const fs = filesOf(wid); return fs.find(f => /octavo|choir/i.test(f.type)) || fs.find(f => /cantor/i.test(f.type)) || fs[0]; };

        // Keine Instrumentalstimme in der gewählten Fassung → Stück grau/kompakt (15.12.2026)
        const noParts = (wid) => !filesOf(wid).some(f => f.instrument && !/^all parts$/i.test(f.instrument) && !/full score|octavo/i.test(f.type || ''));
        const pieceHtml = (p) => {
            const w = works[p.worksId] || { title: 'Work ' + p.worksId, composer: '' };
            return `<div class="pn-piece" data-wid="${p.worksId}">
                <div class="pn-title"><div class="pn-sec">${esc(p.section || '')}</div><div class="pn-name">${esc(w.title)}${w.composer ? `<span class="pn-comp">${esc(w.composer)}</span>` : ''}</div>${w.scoring ? `<div class="pn-comp" title="Sheets of this scoring only — change it with 🎼 in the service window">🎼 ${esc(w.scoring)}</div>` : ''}
                    <button type="button" class="pn-tac" data-act="tacet" title="Spoken or chanted: the musicians get no music for this piece (cover sheet says tacet)">🚫 No instruments</button></div>
                <div><div class="pn-lines"></div>
                    <div class="pn-tacbox">🚫 No instruments — spoken / chanted. Musicians get no music (cover sheet: tacet).
                        <label title="The organ gets nothing either — the piece is left out of the organist folder (= organ folder)"><input type="checkbox" data-f="organtoo"> Organ too</label>
                        <button type="button" data-act="untacet">Undo</button></div>
                    <div class="pn-tools"><button type="button" data-act="add">+ Line</button>
                        ${noParts(p.worksId) ? '<span class="pn-nopart">no instrumental parts in this scoring — nobody gets music unless you add a sheet</span>' : ''}
                        <select data-act="quick"><option value="">Quick…</option><option value="organ">Organ plays the choir part</option><option value="organfull">Organist gets the full score</option><option value="all">Same sheet for all musicians</option><option value="satb">Instruments on S / A / T / B</option><option value="piano">Piano instead of organ</option></select>
                        <span class="pn-noorgan" title="Left out of the organist folder (= organ folder)">🚫 Organ<button type="button" data-act="organback" title="Organ plays again">✕</button></span></div></div>
            </div>`;
        };
        paneEl.innerHTML = `${pn.pre ? `<div class="pn-prehint">Pre-Music: the concert at ${esc(pn.pre.time || '')} before this Mass — same musicians. Instructions are kept with the concert.</div>` : ''}
            <div class="pn-piece pn-gen" data-wid="0"><div class="pn-title"><div class="pn-sec">${esc(pn.genSec)}</div><div class="pn-name">General instructions</div><div class="pn-comp">call time, attire, set-up …</div></div>
                <div><div class="pn-lines"></div><div class="pn-tools"><button type="button" data-act="add">+ Line</button></div></div></div>
            ${pieces.map(pieceHtml).join('') || '<p style="color:#64748b;padding:12px 0;">No music selected at this service yet.</p>'}`;
        // Hinweisfeld wächst mit dem Text (Enter = neue Zeile)
        const grow = (t) => { if (!t || !t.isConnected) return; t.style.height = 'auto'; t.style.height = Math.max(28, t.scrollHeight + 2) + 'px'; };
        const fullOf = (l) => !l.querySelector('.pn-fs').hidden && l.querySelector('[data-f="full"]').checked;
        const mark = (block) => block.classList.toggle('pn-any', !!block.querySelector('.pn-line')) | block.classList.toggle('pn-has', [...block.querySelectorAll('.pn-line')].some(l => l.querySelector('[data-f="note"]').value.trim() || (l.querySelector('[data-f="file"]')?.value || '0') !== '0' || fullOf(l)));
        const addLine = (block, r = {}) => {
            const wid = Number(block.dataset.wid);
            const el = document.createElement('div');
            el.className = 'pn-line';
            el.innerHTML = `<select data-f="target">${targetOptions(r.target ?? '')}</select>
                ${wid ? `<select data-f="file">${fileOptions(wid, r.fileId || 0)}</select>` : ''}
                <textarea data-f="note" rows="1" maxlength="2000" placeholder="${wid ? 'e.g. Play the SOPRANO line, 8va in verse 3' : 'e.g. Call time 10:30 in the loft, black attire'} — Enter for a new line">${esc(r.note || '')}</textarea>
                <label class="pn-fs" title="${wid ? 'The organist also gets the full score of this piece' : 'The organist also gets the full score of every piece'}"><input type="checkbox" data-f="full" ${r.fullScore ? 'checked' : ''}>＋ Full score</label>
                <button type="button" class="pn-del" title="Remove">✕</button>`;
            // Haken „Full score“ nur, wenn die Zeile den Organisten meint (Organist oder ein Orgel-Instrument)
            const fsShow = () => { el.querySelector('.pn-fs').hidden = !/organ/i.test(el.querySelector('[data-f="target"]').value); };
            el.querySelector('[data-f="target"]').addEventListener('change', fsShow); fsShow();
            el.querySelector('.pn-del').onclick = () => { el.remove(); mark(block); };
            el.addEventListener('input', (e) => { if (e.target.tagName === 'TEXTAREA') grow(e.target); mark(block); });
            el.addEventListener('change', () => mark(block));
            block.querySelector('.pn-lines').appendChild(el);
            grow(el.querySelector('textarea'));
            mark(block);
            return el;
        };
        paneEl.querySelectorAll('.pn-piece').forEach(block => {
            const wid = Number(block.dataset.wid);
            // Zeile mit Ziel + tacet = dieser Musiker spielt hier nicht (15.12.2026)
            rows.filter(r => r.worksId === wid && (!r.tacet || r.target)).forEach(r => addLine(block, r.tacet ? { ...r, fileId: -1 } : r));
            // „No instruments“: Schalter + „Organ too“
            const tac = rows.find(r => r.worksId === wid && r.tacet && !r.target);
            if (wid && noParts(wid)) block.classList.add('pn-noparts');
            if (tac && (tac.tacet & 1)) { block.classList.add('pn-tacet'); block.querySelector('[data-f="organtoo"]').checked = !!(tac.tacet & 2); }
            else if (tac && (tac.tacet & 2)) block.classList.add('pn-noorg');
            block.querySelector('[data-act="organback"]')?.addEventListener('click', () => block.classList.remove('pn-noorg'));
            block.querySelector('[data-act="tacet"]')?.addEventListener('click', () => block.classList.add('pn-tacet'));
            block.querySelector('[data-act="untacet"]')?.addEventListener('click', () => block.classList.remove('pn-tacet'));
            block.querySelector('[data-act="add"]').onclick = () => addLine(block).querySelector('[data-f="note"]').focus();
            const q = block.querySelector('[data-act="quick"]');
            if (q) q.onchange = () => {
                const cs = choirSheet(wid);
                if (q.value === 'organfull') addLine(block, { target: 'Organist', fullScore: true });
                if (q.value === 'organ') addLine(block, { target: 'Organist', fileId: cs?.id, note: 'Organ doubles the choir parts' });
                if (q.value === 'all') addLine(block, { target: '', fileId: cs?.id });
                if (q.value === 'satb') ['Soprano', 'Alto', 'Tenor', 'Bass'].forEach((v, i) => addLine(block, { target: targets.seats[i] || targets.seats[0] || '', fileId: cs?.id, note: `Play the ${v.toUpperCase()} line` }));
                if (q.value === 'piano') {
                    // Klavier spielt statt Orgel: Zeile Piano + Chorblatt, Stück raus aus der Orgel-/Organisten-Mappe
                    const piano = targets.seats.find(s => /piano|keyboard/i.test(s));
                    addLine(block, { target: piano || '', fileId: cs?.id, note: piano ? '' : 'Piano (no piano booked yet)' });
                    block.classList.add('pn-noorg');
                }
                q.value = '';
            };
        });

    }

    const close = () => { back.remove(); document.removeEventListener('keydown', onKey, true); };
    const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } };
    document.addEventListener('keydown', onKey, true);
    back.addEventListener('mousedown', (e) => { if (e.target === back) close(); });
    back.querySelector('.pn-cancel').onclick = close;
    const fullOf = (l) => !l.querySelector('.pn-fs').hidden && l.querySelector('[data-f="full"]').checked;
    back.querySelector('.pn-save').onclick = async () => {
        const collect = (paneEl) => [...paneEl.querySelectorAll('.pn-piece')].map(block => ({
            worksId: Number(block.dataset.wid),
            rows: [...block.querySelectorAll('.pn-line')].map(l => ({ target: l.querySelector('[data-f="target"]').value,
                fileId: Number(l.querySelector('[data-f="file"]')?.value || 0), note: l.querySelector('[data-f="note"]').value.trim(), fullScore: fullOf(l) }))
                .map(r => r.fileId === -1 ? { target: r.target, note: r.note, tacet: /organ/i.test(r.target) ? 2 : 1 } : r)
                .filter(r => r.note || r.fileId || r.fullScore || r.tacet)
                .concat(block.classList.contains('pn-tacet') ? [{ target: '', tacet: block.querySelector('[data-f="organtoo"]').checked ? 3 : 1 }]
                    : block.classList.contains('pn-noorg') ? [{ target: '', tacet: 2 }] : []),
        }));
        try {
            let saved = 0, own = 0;
            for (const pn of panes) {
                const r = await post({ action: 'save_all', serviceId: pn.serviceId, pieces: collect(pn.el) });
                saved += r.saved || 0;
                if (pn.serviceId === serviceId) own = r.saved || 0;
            }
            notify.success(saved ? `Instructions saved (${saved}) — regenerate the PDFs to include them` : 'Instructions removed');
            close();
            onSaved(own);
        } catch (e) { notify.error(e.message); }
    };
    document.body.appendChild(back);
    growAll();   // erst jetzt im DOM → Höhe messbar
}
