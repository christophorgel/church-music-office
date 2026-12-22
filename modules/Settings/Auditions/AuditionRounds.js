/**
 * /modules/Settings/Auditions/AuditionRounds.js — Audition-Termine mit persönlichem Buchungslink (seit 08.10.2026).
 *
 * Leiste unter den Bereichs-Reitern: „All applicants" + je Termin ein Chip + „+ Audition day".
 * Ein Termin zeigt Zeitplan (Raster), eingeladene Personen (Link-Status), Programm mit Noten aus dem Archiv.
 * „✉ Send booking links" schickt jeder Person ihren eigenen Link (api/audition-book.php): Zeit wählen, Noten laden.
 * Test-Termine (IsTest) mit Test-Personen an die eigene Adresse — erscheinen nicht in Services/Kalender.
 * Server: api/auditions.php (action=rounds/round/work_search, POST round_*), api/audition-rounds-lib.php.
 * Klick auf den Namen (20.10.2026) → Popup mit Entscheidung (Status wie in „All applicants", ctx.statuses) und Kommentar:
 * speichert beim Tippen; „🌐 → English" übersetzt per KI, das deutsche Original bleibt (AuditionCommentDe).
 * In der Zeile: Etikett der Entscheidung + 💬.
 */
import { notify } from '/src/core/notifications.js';
import { escapeHtml } from '/src/core/utils.js';
import { confirm } from '/src/core/confirmDialog.js';
import { authService } from '/src/core/auth-service.js';
import { formatClock, formatDay } from '/src/core/parish-time.js';

const esc = (v) => escapeHtml(v == null ? '' : String(v));
const rs = { ctx: null, track: 'section_leader', rounds: [], roundId: null, data: null };

// Slots, BookedAt, BookingSentAt: Wanduhrzeit der Pfarrei ('YYYY-MM-DD HH:MM[:SS]', arNow() in PHP)
const fmtTime = (s) => formatClock(String(s ?? '').slice(11, 16));
const fmtDay = (d) => formatDay(String(d ?? '').slice(0, 10), 'full');
const fmtShort = (d) => formatDay(String(d ?? '').slice(0, 10), 'short');
const fmtStamp = (s) => (s ? formatDay(String(s).slice(0, 10), 'short') + ', ' + fmtTime(s) : '');
/** 'HH:MM' + Minuten → 'HH:MM' (Uhrzeit, über Mitternacht weiter) */
const clockPlus = (hhmm, min) => { const [h, m] = String(hhmm).split(':').map(Number); const t = ((h * 60 + m + min) % 1440 + 1440) % 1440; return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`; };
const name = (p) => `${p.FirstName || ''} ${p.LastName || ''}`.trim() || 'Unnamed';

/**
 * Einbinden (Auditions.js): ctx = { root, api, post, openModal, setListVisible(bool), applicants() }.
 * Bei jedem Laden der Liste bzw. Bereichswechsel erneut aufrufen.
 */
export async function mountRounds(ctx, track) {
    rs.ctx = ctx;
    if (rs.track !== track) { rs.track = track; rs.roundId = null; }
    await loadRounds();
}

/** Ist gerade ein Termin offen? (dann blendet Auditions.js die Bewerberliste aus) */
export const roundOpen = () => rs.roundId != null;

async function loadRounds() {
    try { rs.rounds = (await rs.ctx.api(`action=rounds&track=${rs.track}`)).rounds || []; }
    catch (e) { rs.rounds = []; notify.error(`Auditions: ${e.message}`); }
    if (rs.roundId && !rs.rounds.some(r => Number(r.id) === rs.roundId)) rs.roundId = null;
    renderStrip();
    if (rs.roundId) await openRound(rs.roundId); else showList();
}

function renderStrip() {
    const box = rs.ctx.root.querySelector('#audRounds');
    if (!box) return;
    const chip = (r) => {
        const active = Number(r.id) === rs.roundId;
        return `<button type="button" class="aud-round-chip${active ? ' active' : ''}${Number(r.IsTest) ? ' is-test' : ''}" data-round="${r.id}">
            <span class="aud-round-date">${esc(fmtShort(r.AuditionDate))}</span> ${esc(r.Title)}
            ${Number(r.IsTest) ? '<span class="aud-test-badge">TEST</span>' : ''}
            <span class="aud-round-n" title="booked / invited">${r.Booked}/${r.Invited}</span></button>`;
    };
    box.innerHTML = `<button type="button" class="aud-round-chip${rs.roundId ? '' : ' active'}" data-round="">👥 All applicants</button>
        ${rs.rounds.map(chip).join('')}
        <button type="button" class="aud-round-add" data-act="new-round">+ Audition day</button>`;
    box.onclick = (e) => {
        if (e.target.closest('[data-act="new-round"]')) { openRoundEditor(null); return; }
        const b = e.target.closest('[data-round]');
        if (!b) return;
        const id = b.dataset.round ? Number(b.dataset.round) : null;
        if (id === rs.roundId) return;
        rs.roundId = id;
        renderStrip();
        if (id) openRound(id); else showList();
    };
}

function showList() {
    const view = rs.ctx.root.querySelector('#audRoundView');
    if (view) { view.hidden = true; view.innerHTML = ''; }
    rs.ctx.setListVisible(true);
}

// ============================================================
// TERMIN-ANSICHT
// ============================================================

async function openRound(id) {
    try { rs.data = await rs.ctx.api(`action=round&id=${id}`); }
    catch (e) { notify.error(e.message); rs.roundId = null; renderStrip(); showList(); return; }
    rs.ctx.setListVisible(false);
    renderRound();
}

async function refreshRound() {
    await openRound(rs.roundId);
    try { rs.rounds = (await rs.ctx.api(`action=rounds&track=${rs.track}`)).rounds || []; renderStrip(); } catch { /* Leiste bleibt */ }
}

function linkState(p) {
    if (p.AuditionAt) return `<span class="ip-pill tint-green">✓ ${esc(fmtTime(p.AuditionAt))}</span>`;
    if (p.LastBooking && /none of the times/i.test(p.LastBooking)) return '<span class="ip-pill tint-amber">No time fits</span>';
    if (p.BookingSentAt) return `<span class="ip-pill tint-blue" title="Link sent ${esc(fmtStamp(p.BookingSentAt))}">Link sent</span>`;
    return '<span class="ip-pill tint-gray">Not sent</span>';
}

function renderRound() {
    const view = rs.ctx.root.querySelector('#audRoundView');
    const { round: r, people } = rs.data;
    const isTest = Number(r.IsTest) === 1;
    const slots = r.Slots || [];
    const byTime = new Map(people.filter(p => p.AuditionAt).map(p => [p.AuditionAt, p]));
    const end = slots.length ? clockPlus(String(slots[slots.length - 1]).slice(11, 16), Number(r.SlotMinutes) || 0) : null;
    const booked = people.filter(p => p.AuditionAt).length;
    const notSent = people.filter(p => !p.BookingSentAt).length;

    const slotRows = slots.map(s => {
        const p = byTime.get(s);
        return `<div class="aud-slot${p ? ' is-booked' : ''}">
            <div class="aud-slot-time">${esc(fmtTime(s))}</div>
            ${p ? `<div class="aud-slot-who"><strong>${esc(name(p))}</strong>${p.VoicePart ? ` <span class="aud-sub">${esc(p.VoicePart)}</span>` : ''}${p.AuditionComment ? ' <span title="Has comments">💬</span>' : ''}
                    ${p.BookedAt ? `<div class="aud-sub">booked ${esc(fmtStamp(p.BookedAt))}</div>` : '<div class="aud-sub">set by the music office</div>'}</div>
                  <button type="button" class="btn-icon" data-act="clear-slot" data-id="${p.id}" title="Free this time">✕</button>`
                : '<div class="aud-slot-who aud-sub">free</div>'}
        </div>`;
    }).join('');

    const slotOpts = (p) => ['<option value="">— no time —</option>', ...slots.map(s => {
        const other = byTime.get(s);
        const taken = other && other.id !== p.id;
        return `<option value="${esc(s)}" ${p.AuditionAt === s ? 'selected' : ''} ${taken ? 'disabled' : ''}>${esc(fmtTime(s))}${taken ? ' (taken)' : ''}</option>`;
    })].join('');

    const peopleRows = people.length ? people.map(p => `<tr data-pid="${p.id}">
            <td><button type="button" class="aud-name-btn" data-act="open-person" data-id="${p.id}" title="Decision and comments"><strong>${esc(name(p))}</strong></button>${Number(p.IsTest) ? ' <span class="aud-test-badge">TEST</span>' : ''}
                <span data-pill="${p.id}">${personPills(p)}</span><div class="aud-sub">${esc(p.VoicePart || '')}</div><div class="aud-sub aud-mail">${esc(p.Email || '— no email —')}</div></td>
            <td>${linkState(p)}${p.BookingSentAt && !p.AuditionAt ? `<div class="aud-sub">sent ${esc(fmtStamp(p.BookingSentAt))}</div>` : ''}</td>
            <td><select class="field-select aud-slot-pick" data-act="set-slot" data-id="${p.id}">${slotOpts(p)}</select></td>
            <td class="aud-row-acts">
                ${p.Link ? `<button type="button" class="btn-icon" data-act="copy" data-link="${esc(p.Link)}" title="Copy personal link">🔗</button>
                <a class="btn-icon" href="${esc(p.Link)}" target="_blank" rel="noopener" title="Open their page">↗</a>` : ''}
                ${p.Email ? `<button type="button" class="btn-icon${p.BookingSentAt ? '' : ' aud-send-one'}" data-act="send-one" data-id="${p.id}" title="${p.BookingSentAt ? 'Send the booking link again' : 'Send the booking link to this person'}">✉</button>` : ''}
                <button type="button" class="btn-icon" data-act="remove" data-id="${p.id}" title="${Number(p.IsTest) ? 'Delete test person' : 'Remove from this audition'}">🗑</button>
            </td></tr>`).join('')
        : `<tr><td colspan="4" class="aud-empty">Nobody invited yet — ${isTest ? 'add test people' : 'invite applicants'} to start.</td></tr>`;

    const program = (r.Program || []).map((it, i) => `<li class="aud-prog-click" data-act="edit-program" title="Click to change the pieces"><span class="aud-prog-n">${i + 1}</span><div>
            <div><strong>${esc(it.title)}</strong>${it.composer ? ` <span class="aud-sub">— ${esc(it.composer)}</span>` : ''}</div>
            ${it.note ? `<div class="aud-sub">${esc(it.note)}</div>` : ''}
            ${(it.files || []).length || it.part ? `<div class="aud-prog-files">${(it.files || []).map(f => `<span class="aud-file-chip">📄 ${esc(f.label)}</span>`).join('')}
                ${it.part ? `<span class="aud-part-chip" title="What people applying for two voices sing here">two voices → ${esc(it.part)}</span>` : ''}
                ${it.secret ? '<span class="aud-part-chip" title="Applicants do not see this music — it is only in the booklet">🔒 booklet only</span>' : ''}</div>` : ''}
        </div></li>`).join('');

    view.hidden = false;
    view.innerHTML = `
        <div class="card aud-round-hd">
            <div>
                <div class="aud-round-title">${esc(r.Title)} ${isTest ? '<span class="aud-test-badge">TEST</span>' : ''}${Number(r.Closed) ? ' <span class="ip-pill tint-gray">Booking closed</span>' : ''}</div>
                <div class="aud-round-facts">📅 ${esc(fmtDay(r.AuditionDate))} · 🕖 ${esc(slots.length ? fmtTime(slots[0]) : '')}${end ? `–${esc(formatClock(end))}` : ''}
                    · ${slots.length} × ${r.SlotMinutes} min${r.Location ? ` · 📍 ${esc(r.Location)}` : ''}</div>
                <div class="aud-round-stats"><strong>${booked}</strong> of ${slots.length} times booked · ${people.length} invited${notSent ? ` · <span class="aud-warn">${notSent} link${notSent === 1 ? '' : 's'} not sent</span>` : ''}</div>
            </div>
            <div class="aud-round-acts">
                <button type="button" class="btn btn-secondary" data-act="edit">✎ Edit</button>
                ${isTest ? '<button type="button" class="btn btn-secondary" data-act="add-test">+ Test people</button>' : ''}
                <button type="button" class="btn btn-secondary" data-act="invite">+ Invite applicants</button>
                <a class="btn btn-secondary" href="/api/audition-book.php?preview=${r.id}" target="_blank" rel="noopener" title="See the page the invited people get">👁 Preview page</a>
                <button type="button" class="btn btn-secondary" data-act="booklet" title="One PDF: schedule, evaluation sheet + CV for everyone, all the music">📘 Booklet</button>
                <button type="button" class="btn btn-primary" data-act="send" ${people.length ? '' : 'disabled'}>✉ Send booking links</button>
            </div>
        </div>
        <div class="aud-round-grid">
            <div class="card aud-round-col">
                <div class="aud-col-title">Schedule</div>
                <div class="aud-slots">${slotRows || '<div class="aud-empty">No times</div>'}</div>
            </div>
            <div class="aud-round-col">
                <div class="card">
                    <div class="aud-col-title">Invited</div>
                    <table class="data-table aud-people"><thead><tr><th>Name</th><th>Link</th><th>Time</th><th></th></tr></thead><tbody>${peopleRows}</tbody></table>
                </div>
                <div class="card">
                    <div class="aud-col-title aud-col-title-row"><span>Audition program <span class="aud-sub">— what they see and download on their page</span></span>
                        <button type="button" class="btn btn-secondary btn-sm" data-act="edit-program">✎ Change pieces</button></div>
                    ${program ? `<ol class="aud-prog">${program}</ol>` : '<div class="aud-empty aud-prog-click" data-act="edit-program">No pieces yet — click to add them.</div>'}
                </div>
            </div>
        </div>`;

    view.onclick = async (e) => {
        const b = e.target.closest('[data-act]');
        if (!b || b.tagName === 'SELECT') return;
        const act = b.dataset.act;
        if (act === 'edit') openRoundEditor(r);
        if (act === 'edit-program') openRoundEditor(r, { programOnly: true });
        if (act === 'invite') openInvite();
        if (act === 'add-test') openAddTest();
        if (act === 'send') openSend();
        if (act === 'send-one') openSend([Number(b.dataset.id)]);
        if (act === 'booklet') openBooklet();
        if (act === 'open-person') openPerson(Number(b.dataset.id));
        if (act === 'copy') {
            try { await navigator.clipboard.writeText(b.dataset.link); notify.success('Link copied'); } catch { window.prompt('Personal link:', b.dataset.link); }
        }
        if (act === 'clear-slot') {
            try { await rs.ctx.post({ action: 'round_slot', roundId: r.id, id: Number(b.dataset.id), slot: '' }); await refreshRound(); } catch (err) { notify.error(err.message); }
        }
        if (act === 'remove') {
            const p = people.find(x => x.id === Number(b.dataset.id));
            const test = Number(p?.IsTest) === 1;
            if (!await confirm({ message: test ? `Delete the test person ${name(p)}?` : `Remove ${name(p)} from this audition? Their application stays.`, danger: test })) return;
            try { await rs.ctx.post({ action: 'round_unassign', roundId: r.id, id: p.id }); await refreshRound(); } catch (err) { notify.error(err.message); }
        }
    };
    view.onchange = async (e) => {
        const sel = e.target.closest('[data-act="set-slot"]');
        if (!sel) return;
        try { await rs.ctx.post({ action: 'round_slot', roundId: r.id, id: Number(sel.dataset.id), slot: sel.value }); await refreshRound(); }
        catch (err) { notify.error(err.message); await refreshRound(); }
    };
}

const statusOf = (p) => (rs.ctx.statuses ? rs.ctx.statuses() : []).find(x => x.value === p.Status);

/** Etikett der Entscheidung + 💬 in der Zeile (Popup per Klick auf den Namen). */
function personPills(p) {
    const st = statusOf(p);
    return `${st ? `<span class="ip-pill ${st.tint}">${esc(st.label)}</span>` : ''}${p.AuditionComment ? ' <span title="Has comments">💬</span>' : ''}`;
}

function originalBox(p) {
    return p.AuditionCommentDe ? `<details class="aud-cmt-orig"><summary>Original (Deutsch)</summary><div>${esc(p.AuditionCommentDe).replace(/\n/g, '<br>')}</div></details>` : '';
}

/** Popup je Person: Entscheidung (Status wie in „All applicants") + Kommentar mit Übersetzung. Speichert sofort. */
function openPerson(id) {
    const p = rs.data?.people.find(x => x.id === id);
    if (!p) return;
    const list = rs.ctx.statuses ? rs.ctx.statuses() : [];
    const { el, close } = rs.ctx.openModal(`
        <div class="aud-hd">
            <div><div class="aud-title">${esc(name(p))}</div>
                <div class="aud-sub">${esc([p.VoicePart, p.AuditionAt && fmtTime(p.AuditionAt)].filter(Boolean).join(' · '))}</div></div>
            <div class="aud-hd-actions"><button type="button" class="aud-x" data-act="close" aria-label="Close" title="Close (Esc)">×</button></div>
        </div>
        <div class="aud-person-body">
            <label class="aud-field"><span>Decision</span><select class="field-select" data-f="Status">${
                list.map(x => `<option value="${esc(x.value)}" ${x.value === p.Status ? 'selected' : ''}>${esc(x.label)}</option>`).join('')}</select></label>
            <label class="aud-field"><span>Comments <small style="font-weight:400">— type in German or English</small></span>
                <textarea class="field-input aud-cmt-ta" rows="6" data-f="AuditionComment" placeholder="How did ${esc(p.FirstName || name(p))} sing?">${esc(p.AuditionComment || '')}</textarea></label>
            <div data-orig>${originalBox(p)}</div>
            <div class="aud-foot" style="justify-content:space-between">
                <button type="button" class="btn btn-secondary" data-act="translate" title="Translate the comment into English (the German text is kept)">🌐 → English</button>
                <div style="display:flex;gap:10px;align-items:center"><span class="aud-sub" data-state></span>
                <button type="button" class="btn btn-primary" data-act="close">Done</button></div>
            </div>
        </div>`, 'aud-person');
    const ta = el.querySelector('[data-f="AuditionComment"]');
    const state = (t) => { el.querySelector('[data-state]').textContent = t; };
    const refreshRow = () => { const pill = rs.ctx.root.querySelector(`[data-pill="${id}"]`); if (pill) pill.innerHTML = personPills(p); };
    let timer = null, saving = Promise.resolve();
    const saveComment = () => {
        clearTimeout(timer); timer = null;
        const value = ta.value;
        if (value === (p.AuditionComment || '')) return saving;
        saving = rs.ctx.post({ action: 'update', id, fields: { AuditionComment: value } })
            .then(() => { p.AuditionComment = value; state('✓ saved'); refreshRow(); })
            .catch(e => { state(''); notify.error(`Comment not saved: ${e.message}`); });
        return saving;
    };
    ta.addEventListener('input', () => { state('…'); clearTimeout(timer); timer = setTimeout(saveComment, 700); });
    setTimeout(() => ta.focus(), 50);
    el.querySelector('[data-f="Status"]').addEventListener('change', async (e) => {
        const sel = e.target, before = p.Status;
        try {
            await rs.ctx.post({ action: 'update', id, fields: { Status: sel.value } });
            p.Status = sel.value;
            rs.ctx.statusChanged?.(id, sel.value);
            refreshRow(); state('✓ saved');
        } catch (err) { notify.error(err.message); sel.value = before; }
    });
    el.addEventListener('click', async (e) => {
        const act = e.target.closest('[data-act]')?.dataset.act;
        if (act === 'close') { await saveComment(); close(); }
        if (act === 'translate') {
            const text = ta.value.trim();
            if (!text) { notify.info('Type a comment first'); return; }
            clearTimeout(timer); timer = null;
            const btn = e.target.closest('button');
            btn.disabled = true; btn.textContent = '🌐 Translating…';
            try {
                const d = await rs.ctx.post({ action: 'translate_comment', id, text });
                Object.assign(p, { AuditionComment: d.comment, AuditionCommentDe: d.original });
                ta.value = d.comment;
                el.querySelector('[data-orig]').innerHTML = originalBox(p);
                refreshRow(); state('✓ translated');
            } catch (err) { notify.error(err.message); }
            btn.disabled = false; btn.textContent = '🌐 → English';
        }
    });
    // Esc / Schließen ohne „Done": offenen Kommentar trotzdem speichern
    el.addEventListener('keydown', (e) => { if (e.key === 'Escape') saveComment(); }, true);
}

// ============================================================
// TERMIN ANLEGEN / BEARBEITEN (inkl. Programm aus dem Archiv)
// ============================================================

function openRoundEditor(round, { programOnly = false } = {}) {
    const r = round || { Title: rs.track === 'choir' ? 'Choir voice checks' : 'Section Leader Auditions', AuditionDate: '', StartTime: '19:00', SlotMinutes: 20, SlotCount: 6, Location: '', Intro: '', Program: [], IsTest: 0, Closed: 0 };
    let program = (r.Program || []).map(it => ({ ...it, files: [...(it.files || [])] }));
    const { el, close } = rs.ctx.openModal(`
        <div class="aud-title">${programOnly ? '🎼 Audition program' : round ? '✎ Edit audition day' : '+ New audition day'}</div>
        ${programOnly ? `<div class="aud-sub" style="margin:4px 0 10px">${esc(r.Title)} · ${esc(fmtDay(r.AuditionDate))} — change, add, reorder or remove pieces; tick which music they can download.</div>` : ''}
        <div class="aud-grid" style="margin-top:12px"${programOnly ? ' hidden' : ''}>
            <label class="aud-field aud-wide"><span>Title (shown on their page)</span><input type="text" class="field-input" data-f="Title" value="${esc(r.Title)}"></label>
            <label class="aud-field"><span>Date</span><input type="date" class="field-input" data-f="AuditionDate" value="${esc(r.AuditionDate)}"></label>
            <label class="aud-field"><span>First audition at</span><input type="time" class="field-input" data-f="StartTime" value="${esc(String(r.StartTime).slice(0, 5))}"></label>
            <label class="aud-field"><span>Minutes per person</span><input type="number" min="5" max="120" step="5" class="field-input" data-f="SlotMinutes" value="${esc(r.SlotMinutes)}"></label>
            <label class="aud-field"><span>Number of times</span><input type="number" min="1" max="60" class="field-input" data-f="SlotCount" value="${esc(r.SlotCount)}"></label>
            <label class="aud-field aud-wide"><span>Location</span><input type="text" class="field-input" data-f="Location" value="${esc(r.Location || '')}" placeholder="e.g. Choir room, Our Lady Queen of Angels"></label>
            <label class="aud-field aud-wide"><span>Map pin (shown as a map on their page — paste the coordinates from Google Maps)</span><input type="text" class="field-input" data-f="Map" value="${r.MapLat != null && r.MapLng != null ? esc(`${Number(r.MapLat)}, ${Number(r.MapLng)}`) : ''}" placeholder="33.631801, -117.877150"></label>
            <label class="aud-field aud-wide"><span>Welcome text (optional — shown at the top of their page)</span><textarea class="field-input" rows="3" data-f="Intro" placeholder="Thank you for your interest in singing with us! Please choose a time …">${esc(r.Intro || '')}</textarea></label>
            <div class="aud-wide aud-slot-preview" data-preview></div>
        </div>
        <div class="aud-col-title" style="margin-top:6px"${programOnly ? ' hidden' : ''}>Program</div>
        <div class="aud-prog-edit" data-prog></div>
        <button type="button" class="btn btn-secondary btn-sm" data-act="add-item" style="margin-top:6px">+ Add piece</button>
        <div class="aud-checks"${programOnly ? ' hidden' : ''}>
            <label><input type="checkbox" data-f="IsTest" ${Number(r.IsTest) ? 'checked' : ''}> Test audition (not shown in Services or the calendar)</label>
            ${round ? `<label><input type="checkbox" data-f="Closed" ${Number(r.Closed) ? 'checked' : ''}> Booking closed (links show the time only)</label>` : ''}
        </div>
        <div class="aud-foot" style="justify-content:space-between">
            <div>${round && !programOnly ? '<button type="button" class="btn btn-danger" data-act="delete">Delete</button>' : ''}</div>
            <div style="display:flex;gap:8px"><button type="button" class="btn btn-secondary" data-act="cancel">Cancel</button>
            <button type="button" class="btn btn-primary" data-act="save">${round ? 'Save' : 'Create'}</button></div>
        </div>`, 'aud-compose aud-round-editor');

    const val = (f) => el.querySelector(`[data-f="${f}"]`);
    const preview = () => {
        const n = Math.max(1, Number(val('SlotCount').value) || 1), m = Math.max(5, Number(val('SlotMinutes').value) || 20);
        const [h, mi] = String(val('StartTime').value || '19:00').split(':').map(Number);
        const times = Array.from({ length: n }, (_, i) => formatClock(clockPlus(`${h || 0}:${mi || 0}`, i * m)));
        el.querySelector('[data-preview]').innerHTML = `<span class="aud-sub">Times:</span> ${times.map(t => `<span class="aud-time-chip">${t}</span>`).join('')}`;
    };
    ['SlotCount', 'SlotMinutes', 'StartTime'].forEach(f => val(f).addEventListener('input', preview));
    preview();

    const renderProg = () => {
        el.querySelector('[data-prog]').innerHTML = program.map((it, i) => `<div class="aud-prog-item" data-i="${i}">
            <div class="aud-prog-row"><span class="aud-prog-n">${i + 1}</span>
                <input type="text" class="field-input" data-k="title" value="${esc(it.title)}" placeholder="Piece or task (e.g. A piece of your choice, a cappella)">
                <input type="text" class="field-input aud-prog-comp" data-k="composer" value="${esc(it.composer || '')}" placeholder="Composer">
                <button type="button" class="btn-icon" data-act="up" title="Move up" ${i ? '' : 'disabled'}>↑</button>
                <button type="button" class="btn-icon" data-act="del" title="Remove">✕</button></div>
            <div class="aud-prog-row"><input type="text" class="field-input aud-prog-note" data-k="note" value="${esc(it.note || '')}" placeholder="Note for the singer (e.g. first part, up to m. 22)">
                <label class="aud-part-pick" title="For people who apply for two voices (e.g. Soprano/Alto)">Two voices sing
                    <select class="field-select" data-k="part">${['', 'Soprano', 'Mezzo-soprano', 'Alto', 'Tenor', 'Baritone', 'Bass'].map(v => `<option value="${v}" ${v === (it.part || '') ? 'selected' : ''}>${v || '—'}</option>`).join('')}</select></label></div>
            <label class="aud-secret-pick" title="E.g. the sight-reading piece: applicants see the title and note, but not the music or composer"><input type="checkbox" data-secret ${it.secret ? 'checked' : ''}> 🔒 Music only in the booklet — applicants don't see it</label>
            <div class="aud-prog-files">
                ${it.workId ? `<span class="aud-sub">From the archive:</span> ${(it.allFiles || it.files).map(f => `<label class="aud-file-pick"><input type="checkbox" data-file="${f.id}" data-label="${esc(f.label)}" ${it.files.some(x => x.id === f.id) ? 'checked' : ''}> ${esc(f.label)}</label>`).join('')}
                    <button type="button" class="btn-link" data-act="unlink">unlink</button>`
                : `<div class="aud-work-search"><input type="search" class="field-input" data-act="search" placeholder="🔎 Link music from the archive (title or composer)…"><div class="aud-work-results" data-results></div></div>`}
            </div></div>`).join('') || '<div class="aud-sub">No pieces yet.</div>';
    };
    // Dateien der verlinkten Werke nachladen (für die Auswahl beim Bearbeiten)
    program.filter(it => it.workId).forEach(async (it) => {
        try { it.allFiles = (await rs.ctx.api(`action=work_files&workId=${it.workId}`)).files; renderProg(); }
        catch { /* nur die gewählten */ }
    });
    renderProg();

    let searchTimer = null;
    el.addEventListener('input', (e) => {
        const item = e.target.closest('[data-i]');
        if (!item) return;
        const it = program[Number(item.dataset.i)];
        if (e.target.dataset.k) { it[e.target.dataset.k] = e.target.value; return; }
        if (e.target.dataset.act === 'search') {
            clearTimeout(searchTimer);
            const q = e.target.value.trim();
            const box = item.querySelector('[data-results]');
            searchTimer = setTimeout(async () => {
                if (q.length < 2) { box.innerHTML = ''; return; }
                try {
                    const works = (await rs.ctx.api(`action=work_search&q=${encodeURIComponent(q)}`)).works || [];
                    box.innerHTML = works.length ? works.map(w => `<button type="button" class="aud-work-hit" data-work='${esc(JSON.stringify(w))}'>
                        <strong>${esc(w.Title)}</strong> <span class="aud-sub">${esc(w.Composer || '')} · ${w.Files.length} file${w.Files.length === 1 ? '' : 's'}</span></button>`).join('')
                        : '<div class="aud-sub" style="padding:6px">Nothing found.</div>';
                } catch (err) { box.innerHTML = `<div class="aud-sub">${esc(err.message)}</div>`; }
            }, 250);
        }
    });
    el.addEventListener('change', (e) => {
        if (e.target.matches('[data-secret]')) { program[Number(e.target.closest('[data-i]').dataset.i)].secret = e.target.checked; return; }
        const cb = e.target.closest('[data-file]');
        if (!cb) return;
        const it = program[Number(cb.closest('[data-i]').dataset.i)];
        const id = Number(cb.dataset.file);
        it.files = cb.checked ? [...it.files.filter(f => f.id !== id), { id, label: cb.dataset.label }] : it.files.filter(f => f.id !== id);
    });
    el.addEventListener('click', async (e) => {
        const hit = e.target.closest('[data-work]');
        if (hit) {
            const w = JSON.parse(hit.dataset.work);
            const it = program[Number(hit.closest('[data-i]').dataset.i)];
            Object.assign(it, { workId: Number(w.id), allFiles: w.Files, title: it.title || w.Title, composer: it.composer || w.Composer,
                                files: w.Files.filter(f => /octavo|piano|organ|score/i.test(f.label)).slice(0, 1) });
            if (!it.files.length && w.Files.length) it.files = [w.Files[0]];
            renderProg();
            return;
        }
        const act = e.target.closest('[data-act]')?.dataset.act;
        const i = Number(e.target.closest('[data-i]')?.dataset.i);
        if (act === 'add-item') { program.push({ title: '', composer: '', note: '', workId: null, files: [], part: '' }); renderProg(); el.querySelector('.aud-prog-item:last-child [data-k="title"]')?.focus(); }
        if (act === 'del') { program.splice(i, 1); renderProg(); }
        if (act === 'up' && i > 0) { [program[i - 1], program[i]] = [program[i], program[i - 1]]; renderProg(); }
        if (act === 'unlink') { Object.assign(program[i], { workId: null, files: [], allFiles: null }); renderProg(); }
        if (act === 'cancel') close();
        if (act === 'delete') {
            if (!await confirm({ message: `Delete “${r.Title}”? Invited applicants stay in the list (only their time is cleared); test people are deleted.`, danger: true })) return;
            try { await rs.ctx.post({ action: 'round_delete', roundId: r.id }); close(); rs.roundId = null; await loadRounds(); } catch (err) { notify.error(err.message); }
        }
        if (act === 'save') {
            const body = { Track: rs.track };
            el.querySelectorAll('[data-f]').forEach(x => { body[x.dataset.f] = x.type === 'checkbox' ? x.checked : x.value; });
            body.Program = program.filter(it => it.title.trim()).map(({ title, composer, note, workId, files, part, secret }) => ({ title, composer, note, workId, files, part: part || '', secret: !!secret }));
            try {
                const res = await rs.ctx.post({ action: 'round_save', roundId: round?.id || 0, round: body });
                close();
                rs.roundId = res.id;
                await loadRounds();
                notify.success(round ? 'Saved' : 'Audition day created');
            } catch (err) { notify.error(err.message); }
        }
    });
}

// ============================================================
// EINLADEN · TEST-PERSONEN · LINKS VERSCHICKEN
// ============================================================

function openInvite() {
    const { round: r, people } = rs.data;
    const inRound = new Set(people.map(p => p.id));
    const list = rs.ctx.applicants().filter(a => !inRound.has(a.id) && !['hired', 'declined'].includes(a.Status));
    const { el, close } = rs.ctx.openModal(`
        <div class="aud-title">+ Invite applicants</div>
        <div class="aud-sub" style="margin:4px 0 12px">${esc(r.Title)} · ${esc(fmtDay(r.AuditionDate))}. Everyone you tick gets a personal link (sent with ✉ Send booking links).</div>
        ${list.length ? `<div class="aud-pick-list">${list.map(a => `<label class="aud-pick"><input type="checkbox" value="${a.id}" checked>
            <span><strong>${esc(name(a))}</strong> <span class="aud-sub">${esc([a.VoicePart, a.Email || 'no email'].filter(Boolean).join(' · '))}</span></span></label>`).join('')}</div>`
            : '<div class="aud-empty">Everyone in the list is already invited.</div>'}
        <div class="aud-foot" style="justify-content:flex-end">
            <button type="button" class="btn btn-secondary" data-act="cancel">Cancel</button>
            ${list.length ? '<button type="button" class="btn btn-primary" data-act="ok">Invite</button>' : ''}
        </div>`, 'aud-compose');
    el.addEventListener('click', async (e) => {
        const act = e.target.closest('[data-act]')?.dataset.act;
        if (act === 'cancel') close();
        if (act === 'ok') {
            const ids = [...el.querySelectorAll('input:checked')].map(i => Number(i.value));
            if (!ids.length) { notify.info('Nobody selected'); return; }
            try { await rs.ctx.post({ action: 'round_assign', roundId: r.id, ids }); close(); await refreshRound(); } catch (err) { notify.error(err.message); }
        }
    });
}

function openAddTest() {
    const r = rs.data.round;
    const me = authService.getUser()?.email || '';
    const sample = [['Grace', 'Holloway', 'Soprano'], ['Daniel', 'Okafor', 'Tenor'], ['Lucia', 'Fernández', 'Alto'], ['Peter', 'Lindqvist', 'Baritone'], ['Miriam', 'Castellano', 'Mezzo-soprano']];
    const voices = ['Soprano', 'Mezzo-soprano', 'Alto', 'Soprano/Alto', 'Tenor', 'Baritone', 'Bass'];
    const { el, close } = rs.ctx.openModal(`
        <div class="aud-title">+ Test people</div>
        <div class="aud-sub" style="margin:4px 0 12px">Made-up people for trying out the booking page. All their emails go to the address below.</div>
        <label class="aud-field"><span>Email for all test people</span><input type="email" class="field-input" data-email value="${esc(me)}"></label>
        ${sample.map(([f, l, v]) => `<div class="aud-test-row"><input type="text" class="field-input" data-fn value="${esc(f)}"><input type="text" class="field-input" data-ln value="${esc(l)}">
            <select class="field-select" data-v>${voices.map(x => `<option ${x === v ? 'selected' : ''}>${x}</option>`).join('')}</select></div>`).join('')}
        <div class="aud-foot" style="justify-content:flex-end">
            <button type="button" class="btn btn-secondary" data-act="cancel">Cancel</button>
            <button type="button" class="btn btn-primary" data-act="ok">Add</button>
        </div>`, 'aud-compose');
    el.addEventListener('click', async (e) => {
        const act = e.target.closest('[data-act]')?.dataset.act;
        if (act === 'cancel') close();
        if (act === 'ok') {
            const people = [...el.querySelectorAll('.aud-test-row')].map(row => ({ FirstName: row.querySelector('[data-fn]').value, LastName: row.querySelector('[data-ln]').value, VoicePart: row.querySelector('[data-v]').value }));
            try { const res = await rs.ctx.post({ action: 'round_add_test', roundId: r.id, email: el.querySelector('[data-email]').value, people }); close(); notify.success(`${res.added} test people added`); await refreshRound(); }
            catch (err) { notify.error(err.message); }
        }
    });
}

function openBooklet() {
    const { round: r, people } = rs.data;
    const booked = people.filter(p => p.AuditionAt).length;
    const { el, close } = rs.ctx.openModal(`
        <div class="aud-title">📘 Audition booklet</div>
        <div class="aud-sub" style="margin:4px 0 12px">${esc(r.Title)} · ${esc(fmtDay(r.AuditionDate))} — one PDF to print or take to the auditions.</div>
        <div class="aud-checks">
            <label><input type="checkbox" checked disabled> Schedule with all times, names and contacts</label>
            <label><input type="checkbox" data-o="sheets" checked> Evaluation sheet for each person (program, notes, 🙂 😐 🙁)</label>
            <label><input type="checkbox" data-o="cvs" checked> Their CV right after it</label>
            <label><input type="checkbox" data-o="music" checked> All audition music at the end</label>
            <label><input type="checkbox" data-o="unbooked"> Also people without a time yet (${people.length - booked})</label>
        </div>
        <div class="aud-sub" style="margin-top:8px">${booked} of ${people.length} people have chosen a time.</div>
        <div class="aud-foot" style="justify-content:flex-end">
            <button type="button" class="btn btn-secondary" data-act="cancel">Cancel</button>
            <button type="button" class="btn btn-primary" data-act="ok">Create PDF</button>
        </div>`, 'aud-compose');
    el.addEventListener('click', async (e) => {
        const b = e.target.closest('[data-act]');
        if (b?.dataset.act === 'cancel') close();
        if (b?.dataset.act !== 'ok') return;
        const opts = {};
        el.querySelectorAll('[data-o]').forEach(c => { opts[c.dataset.o] = c.checked; });
        b.disabled = true;
        try {
            const { buildAuditionBooklet } = await import('./AuditionBooklet.js');
            const res = await buildAuditionBooklet(r.id, opts, (t) => { b.textContent = t; });
            close();
            notify.success(`Booklet ready — ${res.pages} pages`);
        } catch (err) { notify.error(`Booklet: ${err.message}`); b.disabled = false; b.textContent = 'Create PDF'; }
    });
}

/** onlyIds: nur diese Personen vorab angehakt (✉ in der Zeile), sonst alle ohne verschickten Link */
async function openSend(onlyIds = null) {
    const { round: r, people, director } = rs.data;
    let signature = '';
    try { signature = await (await import('/src/core/email-signature.js')).getSignature(); } catch { /* ohne */ }
    const withEmail = people.filter(p => p.Email);
    const when = fmtDay(r.AuditionDate);
    const first = (r.Slots || [])[0];
    const pieces = (r.Program || []).map((it, i) => `${i + 1}. ${it.title}${it.composer && !it.secret ? ` (${it.composer})` : ''}${it.note ? ` — ${it.note}` : ''}`).join('\n');
    const dual = people.some(p => String(p.VoicePart || '').includes('/'));
    const subject = r.InviteSubject || `${r.Title} – ${formatDay(String(r.AuditionDate ?? '').slice(0, 10), { month: 'long', day: 'numeric' })}`;
    // Zuletzt verschickter Text dieses Termins ist die Vorlage (wird beim Senden gespeichert)
    const body = r.InviteBody || `Hi {firstName},\n\nThank you for your interest! We would love to hear you at our ${r.Title.toLowerCase().includes('audition') ? 'auditions' : 'audition'} on ${when}`
        + `${first ? `, starting at ${fmtTime(first)}` : ''}${r.Location ? ` (${r.Location})` : ''}.\n\n`
        + `Please choose your time and download the music on your personal page:\n{link}\n\n`
        + (pieces ? `Please prepare:\n${pieces}\n\n{voiceNote}\n\n` : '')
        + `If none of the times work for you, just let me know on that page.`
        + (signature ? '' : `\n\nBest regards,\n${director?.name || ''}`);
    const { el, close } = rs.ctx.openModal(`
        <div class="aud-title">✉ Send booking links</div>
        <div class="aud-sub" style="margin:4px 0 10px">Each person gets their own link. {firstName} and {link} are filled in for everyone; {voiceNote} becomes
            “Since you are applying for both soprano and alto, please sing …” for people who apply for two voices (empty for everyone else). Sent from your own Google account — the text is kept for the next invitations.</div>
        ${dual && !(r.InviteBody || '').includes('{voiceNote}') && r.InviteBody ? '<div class="aud-note">Tip: add a line with {voiceNote} so people applying for two voices know what to sing where.</div>' : ''}
        <div class="aud-pick-list aud-pick-compact">${withEmail.map(p => `<label class="aud-pick"><input type="checkbox" value="${p.id}" ${(onlyIds ? onlyIds.includes(p.id) : !p.BookingSentAt) ? 'checked' : ''}>
            <span><strong>${esc(name(p))}</strong> <span class="aud-sub">${esc(p.Email)}${p.BookingSentAt ? ` · already sent ${esc(fmtStamp(p.BookingSentAt))}` : ''}</span></span></label>`).join('')
            || '<div class="aud-empty">Nobody has an email address.</div>'}</div>
        <label class="aud-field" style="margin-top:10px"><span>Subject</span><input type="text" class="field-input" data-subject value="${esc(subject)}"></label>
        <label class="aud-field"><span>Message</span><textarea class="field-input" rows="13" data-body>${esc(body)}</textarea></label>
        ${signature ? '<div class="aud-sub">Your email signature is added below the message.</div>' : ''}
        <div class="aud-foot" style="justify-content:flex-end">
            <button type="button" class="btn btn-secondary" data-act="cancel">Cancel</button>
            <button type="button" class="btn btn-primary" data-act="ok">Send</button>
        </div>`, 'aud-compose');
    el.addEventListener('click', async (e) => {
        const b = e.target.closest('[data-act]');
        if (b?.dataset.act === 'cancel') close();
        if (b?.dataset.act === 'ok') {
            const ids = [...el.querySelectorAll('.aud-pick input:checked')].map(i => Number(i.value));
            if (!ids.length) { notify.info('Nobody selected'); return; }
            b.disabled = true; b.textContent = `Sending ${ids.length}…`;
            try {
                const res = await rs.ctx.post({ action: 'round_send', roundId: r.id, ids, subject: el.querySelector('[data-subject]').value, body: el.querySelector('[data-body]').value, signature: !!signature });
                close();
                if (res.failed?.length) notify.error(`Not sent: ${res.failed.join(', ')}`);
                if (res.sent) notify.success(`${res.sent} link${res.sent === 1 ? '' : 's'} sent`);
                await refreshRound();
            } catch (err) { notify.error(err.message); b.disabled = false; b.textContent = 'Send'; }
        }
    });
}
