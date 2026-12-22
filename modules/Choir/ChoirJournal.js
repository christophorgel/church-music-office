/**
 * /modules/Choir/ChoirJournal.js — Chor-Journal (04.10.2026): Notizen nach Proben und Chormessen eines Chors.
 * Öffnet sich über „Journal“ auf der Chor-Seite (Choir.js) oder per Dashboard-Hinweis.
 *  - Liste: vergangene Proben/Messen des Chors (neueste oben) + offene „Rehearse again“-Punkte
 *  - Dienst: allgemeine Notiz + Notiz je Stück (bei Proben die geprobten Stücke mit Takten), Stimme, „Rehearse again“
 *  - Diktat (18.10.2026): 🎤 neben jedem Notizfeld nutzt die Web Speech API des Browsers (Chrome, Edge, Safari;
 *    Firefox hat sie nicht). Nur der erkannte Text landet im Feld, kein Audio wird gespeichert oder hochgeladen.
 *  - „Assign to pieces“: die KI (api/ai-journal-assign.php) zerlegt die allgemeine Notiz in Teilnotizen je Stück;
 *    Vorschau zum Nachbessern, „Save N notes“ legt sie über die Journal-API an. Nichts wird ohne Bestätigung gespeichert.
 * Seit 24.10.2026 ohne Stimmgruppen: jede Notiz gilt dem ganzen Chor (Wunsch des Chorleiters); die KI schreibt Englisch.
 * Daten: api/choir-journal.php (Tabelle ChoirJournal, Migration 160).
 */
import { modalManager } from '/src/components/modal-manager.js';
import { authService } from '/src/core/auth-service.js';
import { notify } from '/src/core/notifications.js';
import { escapeHtml as esc } from '/src/core/utils.js';
import { formatDay } from '/src/core/parish-time.js';

const API = '/api/choir-journal.php';
const ASSIGN_API = '/api/ai-journal-assign.php';
const VOICES = [['', 'All'], ['S', 'Sopranos'], ['A', 'Altos'], ['T', 'Tenors'], ['B', 'Basses']];
const voiceLabel = (v) => (VOICES.find(([k]) => k === v) || [, ''])[1];
/** Spracherkennung des Browsers (Chrome/Edge/Safari); fehlt sie, gibt es keinen 🎤-Knopf. */
const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition || null;

async function api(params, body) {
    const res = await fetch(API + (params ? '?' + new URLSearchParams(params) : ''), body ? {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': authService.getCsrfToken?.() || '' },
        body: JSON.stringify(body),
    } : { credentials: 'same-origin' });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.error || `HTTP ${res.status}`);
    return d;
}

const day = (iso) => formatDay(iso, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });

function ensureStyles() {
    if (document.getElementById('cjStyles')) return;
    const s = document.createElement('style');
    s.id = 'cjStyles';
    s.textContent = `
.cj-modal { width: 860px; }
.cj-head { display: flex; align-items: center; gap: 10px; padding: 16px 20px; border-bottom: 1px solid var(--hairline); }
.cj-head h2 { margin: 0; font-size: 1.1rem; flex: 1; color: var(--color-primary); }
.cj-x { background: none; border: 0; font-size: 1.4rem; line-height: 1; cursor: pointer; color: var(--color-text-muted, #64748b); }
.cj-body { padding: 16px 20px 20px; overflow: auto; }
.cj-sec { font-size: .72rem; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; color: var(--color-text-muted, #64748b); margin: 4px 0 8px; }
.cj-open { background: #fff7ed; border: 1px solid #fed7aa; border-radius: 10px; padding: 10px 14px; margin-bottom: 18px; }
.cj-open li { margin: 4px 0; }
.cj-list { list-style: none; margin: 0; padding: 0; }
.cj-row { display: flex; align-items: center; gap: 12px; padding: 9px 10px; border-bottom: 1px solid var(--hairline); cursor: pointer; border-radius: 6px; }
.cj-row:hover { background: var(--hover-bg, #f1f5f9); }
.cj-date { width: 200px; flex-shrink: 0; font-variant-numeric: tabular-nums; color: var(--color-text-muted, #64748b); font-size: .9rem; }
.cj-title { flex: 1; }
.cj-kind { font-size: .75rem; padding: 1px 7px; border-radius: 10px; background: #e0e7ff; color: #3730a3; margin-left: 6px; }
.cj-kind.mass { background: #fef3c7; color: #92400e; }
.cj-badge { font-size: .8rem; color: var(--color-text-muted, #64748b); white-space: nowrap; }
.cj-badge.none { color: #b45309; }
.cj-back { background: none; border: 0; color: var(--color-primary); cursor: pointer; padding: 0; font: inherit; margin-bottom: 10px; }
.cj-plan { font-size: .85rem; color: var(--color-text-muted, #64748b); margin: -4px 0 12px; white-space: pre-wrap; }
.cj-piece { border: 1px solid var(--hairline); border-radius: 10px; padding: 10px 14px; margin-bottom: 10px; }
.cj-piece h4 { margin: 0; font-size: .98rem; }
.cj-piece .cj-sub { font-size: .8rem; color: var(--color-text-muted, #64748b); }
.cj-note { display: flex; gap: 8px; align-items: flex-start; padding: 6px 0; border-top: 1px dashed var(--hairline); margin-top: 6px; }
.cj-note p { margin: 0; flex: 1; white-space: pre-wrap; }
.cj-note.resolved p { color: var(--color-text-muted, #94a3b8); text-decoration: line-through; }
.cj-meta { font-size: .75rem; color: var(--color-text-muted, #94a3b8); }
.cj-tag { font-size: .72rem; padding: 1px 6px; border-radius: 8px; background: #ffedd5; color: #9a3412; white-space: nowrap; }
.cj-tag.v { background: #e0f2fe; color: #075985; }
.cj-act { background: none; border: 0; cursor: pointer; color: var(--color-text-muted, #94a3b8); font-size: .85rem; padding: 0 2px; }
.cj-act:hover { color: var(--color-primary); }
.cj-add { display: grid; grid-template-columns: 1fr auto; gap: 6px 8px; margin-top: 8px; }
.cj-add textarea { grid-column: 1 / -1; width: 100%; box-sizing: border-box; min-height: 38px; resize: vertical; font: inherit; padding: 6px 8px; border: 1px solid var(--hairline); border-radius: 6px; background: var(--input-bg, #fff); color: inherit; }
.cj-add .cj-opts { display: flex; gap: 12px; align-items: center; font-size: .85rem; flex-wrap: wrap; }
.cj-add select { font: inherit; font-size: .85rem; padding: 2px 4px; }
.cj-empty { color: var(--color-text-muted, #64748b); padding: 16px 0; }
.cj-mic { background: none; border: 1px solid var(--hairline); border-radius: 6px; cursor: pointer; font-size: .95rem; line-height: 1; padding: 3px 7px; }
.cj-mic.on { background: #fee2e2; border-color: #fca5a5; animation: cj-pulse 1.2s ease-in-out infinite; }
@keyframes cj-pulse { 0%, 100% { box-shadow: 0 0 0 0 rgba(220, 38, 38, .35); } 50% { box-shadow: 0 0 0 5px rgba(220, 38, 38, 0); } }
.cj-assign { margin-left: auto; }
.cj-preview { margin-top: 10px; border: 1px solid var(--brand-line, #C8CEE9); background: var(--brand-softer, #F0F2F9); border-radius: 10px; padding: 10px 12px; }
.cj-preview .cj-sec { margin-top: 0; }
.cj-prow { display: grid; grid-template-columns: minmax(140px, 1fr) auto; gap: 4px 8px; padding: 8px 0; border-top: 1px dashed var(--hairline); font-size: .85rem; }
.cj-prow:first-of-type { border-top: 0; }
.cj-prow textarea { grid-column: 1 / -1; width: 100%; box-sizing: border-box; min-height: 34px; resize: vertical; font: inherit; padding: 5px 8px; border: 1px solid var(--hairline); border-radius: 6px; background: var(--input-bg, #fff); color: inherit; }
.cj-prow .cj-popts { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
.cj-prow select { font: inherit; font-size: .85rem; padding: 2px 4px; max-width: 320px; }
.cj-pfoot { display: flex; gap: 8px; align-items: center; justify-content: flex-end; margin-top: 8px; }
.cj-pfoot .cj-phint { margin-right: auto; font-size: .8rem; color: var(--color-text-muted, #64748b); }
`;
    document.head.appendChild(s);
}

/**
 * Journal eines Chors öffnen. dienstId: gleich diesen Dienst zeigen (Dashboard-Hinweis).
 * @param {{id:string|number, Name?:string}} choir
 */
export async function openChoirJournal(choir, dienstId = null) {
    ensureStyles();
    const el = document.createElement('div');
    el.className = 'mm-modal cj-modal';
    el.innerHTML = `<div class="cj-head"><h2>📝 Journal · ${esc(choir.Name || choir.name || 'Choir')}</h2>
        <button type="button" class="cj-x" aria-label="Close">×</button></div><div class="cj-body">Loading…</div>`;
    document.body.appendChild(el);
    modalManager.open(el, { closeOnEsc: true, closeOnBackdrop: true, onClose: () => { stopDictation(); el.remove(); } });
    const close = () => { stopDictation(); try { modalManager.close(el); } catch { /* zu */ } el.remove(); };
    el.querySelector('.cj-x').onclick = close;
    const body = el.querySelector('.cj-body');
    const choirId = String(choir.id);

    async function showList() {
        body.innerHTML = 'Loading…';
        let d;
        try { d = await api({ choir: choirId }); } catch (e) { body.textContent = 'Could not load: ' + e.message; return; }
        const open = d.open.length ? `<div class="cj-open"><div class="cj-sec">↻ Rehearse again</div><ul style="margin:0;padding-left:18px">
            ${d.open.map(n => `<li><b>${esc(n.workTitle || 'General')}</b>${n.voice ? ` <span class="cj-tag v">${esc(voiceLabel(n.voice))}</span>` : ''} — ${esc(n.note)}
                <span class="cj-meta">· ${esc(day(n.date))}</span>
                <button type="button" class="cj-act" data-resolve="${n.id}" title="Done — rehearsed">✓ done</button></li>`).join('')}</ul></div>` : '';
        body.innerHTML = open + `<div class="cj-sec">Rehearsals &amp; services</div>` + (d.services.length
            ? `<ul class="cj-list">${d.services.map(s => `<li class="cj-row" data-dienst="${s.id}">
                <span class="cj-date">${esc(day(s.date))}${s.time ? ' · ' + esc(s.time) : ''}</span>
                <span class="cj-title">${esc(s.title)}<span class="cj-kind${s.rehearsal ? '' : ' mass'}">${s.rehearsal ? 'Rehearsal' : 'Service'}</span></span>
                <span class="cj-badge${s.notes ? '' : ' none'}">${s.notes ? `📝 ${s.notes}` : '+ add notes'}${s.openRehearse ? ` · ↻ ${s.openRehearse}` : ''}</span></li>`).join('')}</ul>`
            : '<div class="cj-empty">No past rehearsals or services for this choir yet.</div>');
        body.onclick = async (e) => {
            const r = e.target.closest('[data-resolve]');
            if (r) { await act({ action: 'resolve', id: r.dataset.resolve, resolved: true }); showList(); return; }
            const row = e.target.closest('[data-dienst]');
            if (row) showService(row.dataset.dienst);
        };
    }

    async function act(payload) {
        try { return await api(null, payload); } catch (e) { notify.error('Could not save: ' + e.message); return null; }
    }

    function noteHtml(n) {
        return `<div class="cj-note${n.resolved ? ' resolved' : ''}">
            <p>${esc(n.note)}</p>
            ${n.voice ? `<span class="cj-tag v">${esc(voiceLabel(n.voice))}</span>` : ''}
            ${n.rehearse ? `<span class="cj-tag" title="Rehearse again">↻${n.resolved ? ' done' : ''}</span>` : ''}
            <span class="cj-meta">${esc(n.author || '')}</span>
            ${n.rehearse ? `<button type="button" class="cj-act" data-resolve="${n.id}" data-on="${n.resolved ? '0' : '1'}" title="${n.resolved ? 'Mark as open again' : 'Done — rehearsed'}">${n.resolved ? '↺' : '✓'}</button>` : ''}
            <button type="button" class="cj-act" data-del="${n.id}" title="Delete">×</button>
        </div>`;
    }

    const micHtml = () => SpeechRec ? `<button type="button" class="cj-mic" title="Dictate — speech is turned into text in your browser, nothing is recorded">🎤</button>` : '';

    function addFormHtml(workId, hasPieces = false) {
        return `<form class="cj-add" data-work="${workId || ''}">
            <textarea placeholder="${workId ? 'Note on this piece…' : (hasPieces ? 'General note — how did it go? Dictate or type everything here, then let the assistant assign it to the pieces.' : 'General note — how did it go?')}" rows="1"></textarea>
            <div class="cj-opts">
                ${micHtml()}
                ${workId ? `<label><input type="checkbox" name="rehearse"> ↻ Rehearse again</label>` : ''}
                ${!workId && hasPieces ? `<button type="button" class="btn btn-secondary btn-sm cj-assign" title="Let the assistant split this note into one note per piece — you check the result before anything is saved">✨ Assign to pieces</button>` : ''}
            </div>
            <button type="submit" class="btn btn-primary btn-sm">Add</button>
        </form>`;
    }

    // ── Diktat: Web Speech API, Text wird an das Feld angehängt; nur ein Mikrofon zugleich ──
    let activeRec = null;
    function stopDictation() { try { activeRec?.stop(); } catch { /* schon aus */ } }
    function toggleDictation(btn) {
        const ta = btn.closest('form')?.querySelector('textarea');
        if (!ta || !SpeechRec) return;
        if (btn.classList.contains('on')) { stopDictation(); return; }
        stopDictation();
        const rec = new SpeechRec();
        rec.lang = navigator.language || 'en-US';
        rec.continuous = true;
        rec.interimResults = true;
        const base = ta.value.trim() ? ta.value.replace(/\s+$/, '') + ' ' : '';
        let finals = '';
        rec.onresult = (e) => {
            finals = ''; let interim = '';
            for (const r of e.results) { if (r.isFinal) finals += r[0].transcript.trim() + ' '; else interim += r[0].transcript; }
            ta.value = base + finals + interim;
        };
        rec.onerror = (e) => {
            if (e.error === 'not-allowed' || e.error === 'service-not-allowed') notify.error('The browser did not allow the microphone. Allow it for this site and try again.');
            else if (e.error !== 'aborted' && e.error !== 'no-speech') notify.error('Dictation stopped: ' + e.error);
        };
        rec.onend = () => { btn.classList.remove('on'); btn.title = 'Dictate'; if (activeRec === rec) activeRec = null; ta.value = (base + finals).trimEnd(); ta.focus(); };
        try { rec.start(); } catch (e) { notify.error('Dictation could not start: ' + e.message); return; }
        activeRec = rec;
        btn.classList.add('on');
        btn.title = 'Stop dictating';
    }

    async function showService(id) {
        body.innerHTML = 'Loading…';
        let d;
        try { d = await api({ choir: choirId, dienst: id }); } catch (e) { body.textContent = 'Could not load: ' + e.message; return; }
        const s = d.service;
        const notesFor = (w) => d.notes.filter(n => (n.workId || null) === (w || null));
        body.innerHTML = `<button type="button" class="cj-back">← All rehearsals &amp; services</button>
            <h3 style="margin:0 0 4px">${esc(s.title)} <span class="cj-kind${s.rehearsal ? '' : ' mass'}">${s.rehearsal ? 'Rehearsal' : 'Service'}</span></h3>
            <div class="cj-meta" style="margin-bottom:10px">${esc(day(s.date))}${s.time ? ' · ' + esc(s.time) : ''}</div>
            ${s.plan ? `<div class="cj-plan">Plan: ${esc(s.plan)}</div>` : ''}
            <div class="cj-piece cj-general"><h4>General</h4>${notesFor(null).map(noteHtml).join('')}${addFormHtml(null, d.pieces.length > 0)}</div>
            <div class="cj-sec" style="margin-top:14px">${s.rehearsal ? 'Rehearsed pieces' : 'Music'}</div>
            ${d.pieces.length ? d.pieces.map(p => `<div class="cj-piece">
                <h4>${esc(p.title)}</h4><div class="cj-sub">${[p.composer, p.slot, p.measures].filter(Boolean).map(esc).join(' · ')}</div>
                ${notesFor(p.workId).map(noteHtml).join('')}${addFormHtml(p.workId)}</div>`).join('')
            : `<div class="cj-empty">${s.rehearsal ? 'No pieces entered for this rehearsal (Services → rehearsal → choir pieces).' : 'No music entered for this service.'}</div>`}`;
        body.querySelector('.cj-back').onclick = () => { stopDictation(); showList(); };

        // ── KI-Zuordnung: Vorschau unter der allgemeinen Notiz, editierbar, speichert erst auf „Save N notes“ ──
        const pieceOptions = (sel) => `<option value="">General (whole ${s.rehearsal ? 'rehearsal' : 'service'})</option>`
            + d.pieces.map(p => `<option value="${p.workId}" ${String(sel || '') === String(p.workId) ? 'selected' : ''}>${esc(p.title)}${p.composer ? ' – ' + esc(p.composer) : ''}</option>`).join('');
        const previewRow = (n) => `<div class="cj-prow">
            <select name="work" title="Piece">${pieceOptions(n.workId)}</select>
            <div class="cj-popts">
                <label><input type="checkbox" name="rehearse" ${n.rehearse ? 'checked' : ''}> ↻ Rehearse again</label>
                <button type="button" class="cj-act" data-prow-del title="Leave this one out">×</button>
            </div>
            <textarea rows="2">${esc(n.note)}</textarea>
        </div>`;
        const previewCount = (box) => {
            const n = box.querySelectorAll('.cj-prow').length;
            const btn = box.querySelector('.cj-save-all');
            if (btn) { btn.textContent = `Save ${n} note${n === 1 ? '' : 's'}`; btn.disabled = n === 0; }
        };
        async function assignToPieces(form) {
            const ta = form.querySelector('textarea');
            const note = ta.value.trim();
            if (!note) { notify.info('Dictate or type the note first, then assign it.'); ta.focus(); return; }
            stopDictation();
            const btn = form.querySelector('.cj-assign');
            btn.disabled = true; btn.textContent = 'Assigning…';
            let res;
            try {
                const r = await fetch(ASSIGN_API, { method: 'POST', credentials: 'same-origin',
                    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': authService.getCsrfToken?.() || '' },
                    body: JSON.stringify({ choir: choirId, dienst: id, note }) });
                res = await r.json().catch(() => ({}));
                if (!r.ok) throw new Error(res.error || `HTTP ${r.status}`);
            } catch (e) {
                notify.error('Could not assign: ' + e.message);
                btn.disabled = false; btn.textContent = '✨ Assign to pieces';
                return;
            }
            btn.disabled = false; btn.textContent = '✨ Assign to pieces';
            form.closest('.cj-general').querySelector('.cj-preview')?.remove();
            const box = document.createElement('div');
            box.className = 'cj-preview';
            box.innerHTML = `<div class="cj-sec">✨ Suggested notes — check, change, then save</div>
                ${res.notes.map(previewRow).join('')}
                <div class="cj-pfoot"><span class="cj-phint">Nothing is saved yet. Your original note stays in the field above.</span>
                    <button type="button" class="btn btn-secondary btn-sm cj-preview-cancel">Discard</button>
                    <button type="button" class="btn btn-primary btn-sm cj-save-all">Save</button></div>`;
            form.after(box);
            previewCount(box);
            box.querySelector('.cj-preview-cancel').onclick = () => box.remove();
            box.querySelector('.cj-save-all').onclick = async () => {
                const rows = [...box.querySelectorAll('.cj-prow')].map(r => ({
                    work: r.querySelector('[name=work]').value || null,
                    rehearse: r.querySelector('[name=rehearse]').checked,
                    note: r.querySelector('textarea').value.trim(),
                })).filter(r => r.note);
                if (!rows.length) { notify.info('No notes to save.'); return; }
                const saveBtn = box.querySelector('.cj-save-all');
                saveBtn.disabled = true; saveBtn.textContent = 'Saving…';
                let saved = 0;
                for (const r of rows) {
                    const ok = await act({ action: 'save', choir: choirId, dienst: id, work: r.work, voice: '', note: r.note, rehearse: r.work ? r.rehearse : false });
                    if (!ok) break;
                    saved++;
                }
                if (saved === rows.length) { notify.success(`${saved} note${saved === 1 ? '' : 's'} saved`); showService(id); }
                else { notify.error(`${saved} of ${rows.length} notes saved — the rest stayed in the preview`); [...box.querySelectorAll('.cj-prow')].slice(0, saved).forEach(r => r.remove()); saveBtn.disabled = false; previewCount(box); }
            };
        }

        body.onclick = async (e) => {
            const mic = e.target.closest('.cj-mic');
            if (mic) { toggleDictation(mic); return; }
            const assign = e.target.closest('.cj-assign');
            if (assign) { assignToPieces(assign.closest('form')); return; }
            const prowDel = e.target.closest('[data-prow-del]');
            if (prowDel) { const box = prowDel.closest('.cj-preview'); prowDel.closest('.cj-prow').remove(); previewCount(box); return; }
            const r = e.target.closest('[data-resolve]');
            if (r) { if (await act({ action: 'resolve', id: r.dataset.resolve, resolved: r.dataset.on === '1' })) showService(id); return; }
            const del = e.target.closest('[data-del]');
            if (del) {
                if (del.dataset.armed) { if (await act({ action: 'delete', id: del.dataset.del })) showService(id); return; }
                del.dataset.armed = '1'; del.textContent = 'Delete?'; setTimeout(() => { delete del.dataset.armed; del.textContent = '×'; }, 2500);
            }
        };
        body.onsubmit = async (e) => {
            const f = e.target.closest('form.cj-add');
            if (!f) return;
            e.preventDefault();
            const note = f.querySelector('textarea').value.trim();
            if (!note) return;
            stopDictation();
            const btn = f.querySelector('button[type=submit]'); btn.disabled = true;
            const ok = await act({ action: 'save', choir: choirId, dienst: id, work: f.dataset.work || null,
                voice: '', note, rehearse: !!f.querySelector('[name=rehearse]')?.checked });
            if (ok) showService(id); else btn.disabled = false;
        };
        body.onkeydown = (e) => {   // ⌘/Ctrl+Enter speichert
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && e.target.matches('.cj-add textarea')) e.target.form.requestSubmit();
        };
    }

    if (dienstId) showService(String(dienstId)); else showList();
}
