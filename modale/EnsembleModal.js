/**
 * /modale/EnsembleModal.js — Besetzung mit Gage je Einsatz („Ensemble & fees", seit 20.10.2026) im Anwesenheitsfenster.
 *
 * Seit 20.10.2026 abends kein eigenes Fenster mehr: die Plätze stehen direkt in den Tabs von AbsenceModal.js —
 * Sänger-Plätze im Tab „Singers" (Additional singers), Instrumenten-Plätze im Tab „Instrumentalists". Ein Platz:
 * Stimme/Instrument, Person (oder offen), Status Asked/Confirmed/Declined, Gage nur für diesen Einsatz, Notiz;
 * zugesagte Plätze mit Person bekommen den Haken fürs „Confirm". Änderungen speichern sich nach kurzer Pause selbst
 * (ensemble_save ersetzt alle Plätze des Dienstes). Vorlagen fügen Plätze in beide Bereiche ein.
 * Server: api/timesheets.php (ensemble*), api/ensemble-lib.php. Nur für den obersten Admin (attendance.canEnsemble).
 * Ruhigere Optik (20.10.2026): eine Zeile je Platz — Zahlweg/letzte Gage nur als Tooltip, Notiz per ✎, Vorlagen in einem Menü,
 * „+ Add …“ als dezente Zeile unter der Liste.
 */
import { notify } from '/src/core/notifications.js';
import { modalManager } from '/src/components/modal-manager.js';
import { escapeHtml } from '/src/core/utils.js';
import { authService } from '/src/core/auth-service.js';
import { formatDay } from '/src/core/parish-time.js';
import { dataService } from '/src/core/data-service.js';
import { MUSIC_FIELD_REGISTRY } from '/src/core/MusicFieldRegistry.js';
import { openPieceNotes, countPieceNotes } from '/src/core/piece-notes.js';   // 📝 Musiker-Anweisungen (13.12.2026)
import { EMAIL_PDF_ORDER } from '/modale/ServiceMailHelper.js';
import { w9VaultHtml, mountW9Vault, canUseW9Vault } from '/modale/W9Vault.js';

const API = '/api/timesheets.php';
const esc = (v) => escapeHtml(v == null ? '' : String(v));
const INSTR_ROLES = ['Trumpet 1', 'Trumpet 2', 'Trombone 1', 'Trombone 2', 'Horn', 'Tuba', 'Percussion', 'Organ', 'Organ 2', 'Piano',
    'Violin 1', 'Violin 2', 'Viola', 'Cello', 'Double Bass', 'Flute', 'Oboe', 'Clarinet', 'Bassoon', 'Harp', 'Guitar'];
const VOCAL_ROLES = ['Cantor', 'Soprano', 'Soprano 1', 'Soprano 2', 'Mezzo-soprano', 'Alto', 'Alto 1', 'Alto 2', 'Tenor', 'Tenor 1', 'Tenor 2', 'Baritone', 'Bass', 'Bass 1', 'Bass 2', 'Soloist'];
const SECTIONS = {
    vocal: { title: 'Additional singers', add: '+ Add singer', ph: 'Voice', list: 'ensRolesVocal', who: 'singer', roles: VOCAL_ROLES },
    instrumental: { title: 'Instruments', add: '+ Add instrument', ph: 'Instrument', list: 'ensRolesInstr', who: 'musician', roles: INSTR_ROLES },
};
const STATUS = [['asked', 'Asked'], ['confirmed', 'Confirmed'], ['declined', 'Declined']];
const NEW_PERSON = '__new__';
const SHOW_ALL = '__all__';
export const money = (n) => '$' + Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
const shortDay = (d) => (d ? formatDay(d, { month: 'short', day: 'numeric', year: 'numeric' }) : '');
/** Bereich aus der Rolle raten (wie ensGuessSection in PHP): Stimmlage/Kantor → Sänger; 'Bass' allein = Sänger. */
export const guessSection = (role) => (/^(soprano|mezzo|alto|tenor|baritone|bass(\s*\d)?$|cantor|soloist|singer)/i.test(String(role || '').trim()) ? 'vocal' : 'instrumental');

/** Stücke des Dienstes mit Abschnittsname in Reihenfolge der Messe (für die Anweisungs-Tabelle), jedes Werk einmal.
 *  Felder außerhalb von EMAIL_PDF_ORDER (Proclamation, Chorstücke …) kommen zuerst. */
function servicePieces(serviceId) {
    const rec = (dataService.get('Dienste') || []).find(r => String(r.id ?? r.fields?.id) === String(serviceId));
    if (!rec) return [];
    const out = [], seen = new Set();
    // Rang je Spalte: bester bekannter Platz aller Felder mit dieser Spalte (VigilGloria teilt sich „Gloria“ mit Gloria)
    const colRank = {};
    for (const [k, f] of Object.entries(MUSIC_FIELD_REGISTRY)) { const i = EMAIL_PDF_ORDER.indexOf(k); if (i >= 0 && f?.dbKey && !(colRank[f.dbKey] <= i)) colRank[f.dbKey] = i; }
    const rank = (k) => colRank[MUSIC_FIELD_REGISTRY[k]?.dbKey] ?? -1;
    const keys = Object.keys(MUSIC_FIELD_REGISTRY).map((k, i) => [k, i]).sort((a, b) => (rank(a[0]) - rank(b[0])) || (a[1] - b[1])).map(([k]) => k);
    for (const f of keys.filter(k => k !== 'MassSetting').map(k => MUSIC_FIELD_REGISTRY[k])) {   // MassSetting = Verweis auf die Messe, kein eigenes Stück
        const wid = Number(rec[f?.dbKey] ?? rec.fields?.[f?.dbKey]);
        if (!(wid > 0) || seen.has(wid)) continue;
        seen.add(wid); out.push({ worksId: wid, section: f.label || f.dbKey });
    }
    return out;
}

async function call(qs, body) {
    const res = await fetch(body ? API : `${API}?${qs}`, body ? {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': authService.getCsrfToken() || '' }, body: JSON.stringify(body),
    } : { credentials: 'same-origin' });
    const d = await res.json().catch(() => ({}));
    if (!res.ok || d.success === false) throw new Error(d.error || `HTTP ${res.status}`);
    return d;
}

/** Kleines Fenster „Neue Person" (freier Musiker/Sänger) — legt Benutzer an, liefert den Kandidaten oder null. */
export function newMusicianDialog(seat) {
    const vocal = seat.section === 'vocal';
    const f = document.createElement('div');
    f.className = 'mm-modal absence-modal ensemble-modal ens-new';
    f.innerHTML = `<div class="abs-head"><div><div class="abs-eyebrow">New ${vocal ? 'singer' : 'musician'}</div><div class="abs-title">${esc(seat.role || (vocal ? 'Singer' : 'Musician'))}</div></div>
            <button type="button" class="abs-close" data-x>&times;</button></div>
        <div class="abs-body ens-form">
            <label>First name<input class="form-control" data-n="first"></label><label>Last name<input class="form-control" data-n="last"></label>
            <label>Email<input class="form-control" type="email" data-n="email"></label><label>Phone<input class="form-control" data-n="phone"></label>
            <label class="ens-wide">${vocal ? 'Voice' : 'Instrument'}<input class="form-control" data-n="instrument" list="${vocal ? 'ensRolesVocal' : 'ensRolesInstr'}" value="${esc(String(seat.role || '').replace(/\s+\d+$/, ''))}"></label>
            <label class="ens-wide">Mailing address <small>(for the check)</small><textarea class="form-control" rows="2" data-n="address"></textarea></label>
        </div>
        <div class="abs-foot"><button type="button" class="btn btn-secondary" data-x>Cancel</button><button type="button" class="btn btn-primary" data-ok>Add</button></div>`;
    document.body.appendChild(f);
    modalManager.open(f, { closeOnBackdrop: false, closeOnEsc: false });
    const done = (v) => { try { modalManager.close(f); } catch { /* zu */ } f.remove(); return v; };
    setTimeout(() => f.querySelector('[data-n="first"]').focus(), 50);
    return new Promise((resolve) => {
        f.querySelectorAll('[data-x]').forEach(b => b.addEventListener('click', () => resolve(done(null))));
        f.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); resolve(done(null)); } });
        f.querySelector('[data-ok]').addEventListener('click', async () => {
            const body = { action: 'ensemble_new_person' };
            f.querySelectorAll('[data-n]').forEach(i => { body[i.dataset.n] = i.value.trim(); });
            try { resolve(done((await call(null, body)).person)); } catch (e) { notify.error(e.message); }
        });
    });
}

/** W-9-Fenster aus dem Anwesenheitsfenster (20.12.2026): hochladen (verschlüsselt, W9Vault) oder nur „on file“ abhaken.
 *  onChange(hasW9) meldet jede Änderung. */
export function openW9Dialog({ userId, name, onChange }) {
    const f = document.createElement('div');
    f.className = 'mm-modal absence-modal ensemble-modal ens-w9';
    f.innerHTML = `<div class="abs-head"><div><div class="abs-eyebrow">W-9</div><div class="abs-title">${esc(name || 'Musician')}</div></div>
            <button type="button" class="abs-close" data-x>&times;</button></div>
        <div class="abs-body">
            <label style="display:flex;gap:8px;align-items:center;font-weight:600;"><input type="checkbox" data-w9-mark> W-9 on file <small style="font-weight:400;color:var(--color-text-muted);">(also for a paper copy)</small></label>
            ${w9VaultHtml()}
        </div>
        <div class="abs-foot"><button type="button" class="btn btn-primary" data-x>Done</button></div>`;
    document.body.appendChild(f);
    modalManager.open(f, { closeOnBackdrop: true, closeOnEsc: true });
    const mark = f.querySelector('[data-w9-mark]');
    const set = (has) => { mark.checked = !!has; onChange?.(!!has); };
    call(`action=ensemble_w9&userId=${encodeURIComponent(userId)}`).then(d => { mark.checked = !!d.w9; }).catch(e => notify.error(e.message));
    mark.addEventListener('change', async () => {
        try { await call(null, { action: 'ensemble_w9_mark', userId, onFile: mark.checked }); set(mark.checked); notify.success(mark.checked ? 'W-9 marked as on file' : 'W-9 mark removed'); }
        catch (e) { mark.checked = !mark.checked; notify.error(e.message); }
    });
    mountW9Vault(f, userId, { onChange: set });
    const close = () => { try { modalManager.close(f); } catch { /* zu */ } f.remove(); };
    f.querySelectorAll('[data-x]').forEach(b => b.addEventListener('click', close));
}

/**
 * Plätze eines Dienstes für die Tabs. ctx: { serviceId, isPast(), rerender(), onSaved() }.
 * Rückgabe: load(), count(section), sectionHtml(section, {confirmed, drafted, extras}), bind(box, makeSearchable), flush().
 */
export function createEnsembleEditor(ctx) {
    let data = null, seats = [], cands = [], timer = null, chain = Promise.resolve();
    let pnCount = -1;   // gespeicherte Musiker-Anweisungen (−1 = kein Admin, kein Knopf)
    const noteOpen = new WeakSet();   // Plätze, deren Notizfeld aufgeklappt ist (übersteht das Neuzeichnen)

    const cand = (id) => cands.find(x => x.id === id);
    const payText = (s) => {
        if (!s.userId) return '';
        const method = s.payMethod || cand(s.userId)?.payMethod || '';
        if (method) return data.methods[method] || method;
        return Number(s.fee) > 0 ? 'Check request (new)' : 'Volunteer';
    };
    // W-9 (Benutzer.W9OnFile, Migration 230) nur bei Check Request interessant
    const isAp = (s) => (s.payMethod || cand(s.userId)?.payMethod || (Number(s.fee) > 0 ? 'ap' : '')) === 'ap';
    const w9Text = (s) => (s.userId && isAp(s) && cand(s.userId) ? (cand(s.userId).w9 ? 'W-9 on file' : '⚠ no W-9 yet') : '');
    // Gelbes ⚠ neben dem Namen (20.12.2026): bezahlt per Check Request, aber noch kein W-9 → Klick öffnet openW9Dialog
    const needsW9 = (s) => !!(s.userId && isAp(s) && cand(s.userId) && !cand(s.userId).w9);
    const lastText = (s) => {
        const l = s.userId ? cand(s.userId)?.last : null;
        return l ? `last ${money(l.fee)}${l.role ? ` as ${l.role}` : ''} · ${shortDay(l.date)}` : '';
    };
    // Fester Satz aus dem Payment-Profil (Timesheet) → kein Gage-Feld, außer es steht schon eine Gage drin
    const hasRate = (s) => !!s.userId && (data.rateMethods || []).includes(s.payMethod || cand(s.userId)?.payMethod || '');
    const sum = (l) => l.reduce((a, s) => a + (Number(s.fee) || 0), 0);
    const sumText = (section) => {
        const mine = seats.filter(s => s.section === section);
        const conf = mine.filter(s => s.userId && s.status === 'confirmed');
        const open = mine.filter(s => !s.userId).length;
        return mine.length ? `${conf.length} / ${mine.length} confirmed${open ? ` · <span class="ens-warn">${open} open</span>` : ''}${data.leader ? '' : ` · <b>${money(sum(conf))}</b>`}` : '';
    };

    /** Instrument eines Platzes („Trumpet 1“ → „Trumpet“, „Double Bass“ vor „Bass“); '' = unbekannt → kein Filter. */
    function seatInstrument(s) {
        const role = s.section === 'instrumental' ? String(s.role || '').trim().toLowerCase() : '';
        if (!role) return '';
        const names = new Set(INSTR_ROLES.map(r => r.replace(/\s+\d+$/, '')));
        cands.forEach(c => (c.plays || []).forEach(p => names.add(p)));
        const words = ` ${role.replace(/[^a-z]+/g, ' ')} `;
        return [...names].filter(n => words.includes(` ${n.toLowerCase()} `) || words.includes(` ${n.toLowerCase()}s `))
            .sort((a, b) => b.length - a.length)[0] || '';
    }
    const playsIt = (c, instr) => (c.plays || []).some(p => p.toLowerCase() === instr.toLowerCase());

    function personOptions(s) {
        const taken = new Set(seats.filter(x => x !== s && x.userId).map(x => x.userId));
        const opt = c => `<option value="${c.id}" ${c.id === s.userId ? 'selected' : ''}>${esc(c.name)}${c.instrument ? ` — ${esc(c.instrument)}` : ''}${c.last ? ` · last ${money(c.last.fee)}` : ''}</option>`;
        const list = cands.filter(c => !taken.has(c.id) || c.id === s.userId);
        // Instrument gewählt → nur wer es spielt (16.11.2026); „Show everyone…“ hebt den Filter für diesen Platz auf
        const instr = seatInstrument(s);
        const players = instr ? list.filter(c => playsIt(c, instr)) : [];
        if (players.length && !s.showAll) {
            const cur = s.userId && !players.some(c => c.id === s.userId) ? list.filter(c => c.id === s.userId) : [];
            return `<option value="">– Open seat –</option><option value="${NEW_PERSON}">➕ New ${SECTIONS[s.section].who}…</option>`
                + `<optgroup label="${esc(instr)}" data-badge="people">${[...cur, ...players].map(c => opt({ ...c, instrument: playsIt(c, instr) ? instr : c.instrument })).join('')}</optgroup>`
                + `<option value="${SHOW_ALL}">👥 Show everyone…</option>`;
        }
        const musos = list.filter(c => c.musician || c.last), rest = list.filter(c => !c.musician && !c.last);
        return `<option value="">– Open seat –</option><option value="${NEW_PERSON}">➕ New ${SECTIONS[s.section].who}…</option>`
            + (musos.length ? `<optgroup label="Musicians" data-badge="people">${musos.map(opt).join('')}</optgroup>` : '')
            + (rest.length ? `<optgroup label="Everyone else" data-badge="people">${rest.map(opt).join('')}</optgroup>` : '');
    }

    function rowHtml(s, i, { confirmed, drafted, extras }) {
        const sec = SECTIONS[s.section];
        const playing = s.userId && s.status === 'confirmed';
        const uid = String(s.userId || '');
        const x = playing ? extras.find(e => String(e.id) === uid) : null;
        const checked = playing && (drafted.has(uid) ? drafted.get(uid) : (x ? (x.present || !confirmed) : !confirmed));
        const info = [payText(s), w9Text(s), lastText(s)].filter(Boolean).join(' · ');
        const showNote = !!s.note || noteOpen.has(s);
        return `<div class="ens-row ens-st-${s.userId ? s.status : 'open'}" data-ei="${i}">
            <input class="form-control ens-role" data-ef="role" list="${sec.list}" value="${esc(s.role)}" placeholder="${esc(sec.ph)}" maxlength="60">
            <div class="ens-person" title="${esc(info)}"><select data-ef="userId">${personOptions(s)}</select>${needsW9(s) ? `<button type="button" class="ens-w9-warn" data-ens-act="w9" title="No W-9 yet — click to upload or mark it">⚠ W-9</button>` : ''}</div>
            <select class="form-control ens-status" data-ef="status" ${s.userId ? '' : 'disabled'}>${s.userId
                ? STATUS.map(([v, l]) => `<option value="${v}" ${v === s.status ? 'selected' : ''}>${l}</option>`).join('')
                : '<option>Open</option>'}</select>
            ${data.leader ? '' : hasRate(s) && (s.fee == null || s.fee === '') ? `<span class="ens-fee ens-fee-rate" title="Rate from the payment profile (timesheet)">${esc(data.profileRates?.[s.userId] || '—')}</span>` : `<div class="ens-fee"><span>$</span><input class="form-control" data-ef="fee" type="number" min="0" step="5" inputmode="decimal" value="${s.fee ?? ''}" placeholder="${esc(s.userId ? (cand(s.userId)?.last?.fee ?? '') : '')}"></div>`}
            <span class="ens-check">${playing ? `<input type="checkbox" class="att-check" data-uid="${uid}" ${checked ? 'checked' : ''} title="Was there">` : ''}</span>
            <span class="ens-acts">
                <button type="button" class="ens-icon${s.note ? ' has-note' : ''}" data-ens-act="note" title="${s.note ? esc(s.note) : 'Add a note'}">✎</button>
                <button type="button" class="ens-icon ens-del" data-ens-act="del" title="Remove seat">&times;</button>
            </span>
            <input class="form-control ens-note" data-ef="note" value="${esc(s.note)}" placeholder="Note (only for you)" maxlength="255" ${showNote ? '' : 'hidden'}>
        </div>`;
    }

    function queueSave() {
        clearTimeout(timer);
        timer = setTimeout(save, 700);
    }
    function save() {
        clearTimeout(timer); timer = null;
        const payload = { action: 'ensemble_save', serviceId: Number(ctx.serviceId), seats: seats.map(s => ({ role: s.role, section: s.section, userId: s.userId, status: s.status, fee: s.fee, note: s.note })) };
        chain = chain.then(async () => {
            try {
                const d = await call(null, payload);
                data.templates = d.templates; cands = d.candidates;
                await ctx.onSaved?.();
            } catch (e) { notify.error(`Ensemble not saved: ${e.message}`); }
        });
        return chain;
    }

    async function saveTemplate() {
        const roles = seats.filter(s => s.role.trim()).map(s => ({ role: s.role.trim(), section: s.section }));
        if (!roles.length) { notify.info('Give the seats a voice or instrument first'); return; }
        const name = window.prompt('Template name (e.g. Brass Christ the King):', '');
        if (!name?.trim()) return;
        try { data.templates = (await call(null, { action: 'ensemble_template_save', name: name.trim(), roles })).templates; ctx.rerender(); notify.success('Template saved'); }
        catch (err) { notify.error(err.message); }
    }

    return {
        async load() {
            data = await call(`action=ensemble&serviceId=${encodeURIComponent(ctx.serviceId)}`);
            seats = data.seats.map(s => ({ ...s, section: s.section || guessSection(s.role) }));
            cands = data.candidates;
            pnCount = authService.isAdmin?.() ? await countPieceNotes(ctx.serviceId) : -1;
        },
        count: (section) => seats.filter(s => s.section === section).length,
        /** Person als Platz eintragen (Anfrage „Yes" im Anwesenheitsfenster, 17.11.2026): freier Platz mit passender
         *  Stimme zuerst, sonst neuer Platz. false = Person hat in diesem Bereich schon einen Platz. */
        addSeat({ section, role = '', userId, status = 'confirmed' }) {
            if (seats.some(s => s.section === section && s.userId === userId)) return false;
            const r = String(role).toLowerCase();
            const open = seats.find(s => s.section === section && !s.userId && r && String(s.role || '').toLowerCase().startsWith(r))
                || seats.find(s => s.section === section && !s.userId && !String(s.role || '').trim());
            if (open) { open.userId = userId; open.status = status; if (!open.role) open.role = role; }
            else seats.push({ role, section, userId, status, fee: null, note: '' });
            ctx.rerender(); queueSave();
            return true;
        },
        /** Wartende Änderung sofort speichern (vor Anwesenheit/Confirm und beim Schließen). */
        flush() { if (timer) save(); return chain; },
        sectionHtml(section, opts) {
            const sec = SECTIONS[section];
            const list = seats.map((s, i) => [s, i]).filter(([s]) => s.section === section);
            // Vorlagen-Menü seit 25.10.2026 entfernt (nicht genutzt)
            const tpl = '';
            const fee = !data.leader;   // Gruppenleiter: ohne Gage (Standardsatz bzw. vom Music Director gesetzt)
            // Kein Scorings-Kasten und kein „Seats from the music“ mehr (15.12.2026): Fassung wählt man per 🎼 im Dienst-Fenster
            return `<div class="att-section ens-inline${fee ? '' : ' ens-nofee'}" data-ens-sec="${section}">
                <div class="abs-section-title" title="The fee is for this service only. Confirmed seats are paid when you confirm attendance — on their timesheet or check request; people without a pay method get a check request.">${sec.title}
                    <span class="ens-sec-sum" data-ens-sum="${section}">${sumText(section)}</span>${tpl}
                    ${section === 'instrumental' && pnCount >= 0 ? `<button type="button" class="ens-add" data-ens-act="notes" style="flex:none;width:auto;padding:4px 10px;margin-left:auto;${pnCount ? 'background:#dcfce7;border-color:#16a34a;color:#166534;' : ''}" title="Who plays what from which sheet, notes for the musicians — for all pieces of this service">📝 Instructions for musicians${pnCount ? ` (${pnCount})` : ''}
                    ${section === 'instrumental' && pnCount >= 0 ? `<button type="button" class="ens-add" data-ens-act="sendmusic" style="flex:none;width:auto;padding:4px 10px;" title="Email every musician their own music (generated with Generate PDFs)">✉ Send music</button>` : ''}</button>` : ''}</div>
                ${list.length ? `<div class="ens-row ens-head"><span>${section === 'vocal' ? 'Voice' : 'Instrument'}</span><span>${section === 'vocal' ? 'Singer' : 'Musician'}</span><span>Status</span>${fee ? '<span>Fee</span>' : ''}<span title="Was there">✓</span><span></span></div>
                ${list.map(([s, i]) => rowHtml(s, i, opts)).join('')}` : ''}
                <button type="button" class="ens-add" data-ens-act="add" data-sec="${section}">${sec.add}</button>
                <datalist id="${sec.list}">${sec.roles.map(r => `<option value="${esc(r)}">`).join('')}</datalist>
            </div>`;
        },
        /** Ereignisse im Anwesenheits-Kasten (nach jedem Neuzeichnen aufrufen). makeSearchable(sel, ph) wie die Aushilfen. */
        bind(box, makeSearchable) {
            box.querySelectorAll('.ens-inline select[data-ef="userId"]').forEach(sel =>
                makeSearchable(sel, `Open seat — search ${SECTIONS[seats[Number(sel.closest('[data-ei]').dataset.ei)].section].who}…`));
            box.querySelectorAll('.ens-inline').forEach(el => {
                el.addEventListener('input', (e) => {
                    const row = e.target.closest('[data-ei]'); const f = e.target.dataset.ef;
                    if (!row || !['role', 'fee', 'note'].includes(f)) return;
                    const s = seats[Number(row.dataset.ei)];
                    s[f] = f === 'fee' ? (e.target.value === '' ? null : Number(e.target.value)) : e.target.value;
                    if (f === 'fee') {
                        el.querySelector(`[data-ens-sum="${s.section}"]`).innerHTML = sumText(s.section);
                        row.querySelector('.ens-person').title = [payText(s), w9Text(s), lastText(s)].filter(Boolean).join(' · ');
                    }
                    queueSave();
                });
                el.addEventListener('change', async (e) => {
                    const t = e.target;
                    if (t.dataset.ensAct === 'tpl') {
                        const v = t.value; t.value = '';
                        if (v === '__save') { await saveTemplate(); return; }
                        if (v === '__del') {
                            const name = window.prompt(`Delete which template?\n${data.templates.map(x => x.name).join('\n')}`);
                            if (!name) return;
                            try { data.templates = (await call(null, { action: 'ensemble_template_delete', name: name.trim() })).templates; ctx.rerender(); notify.success('Template deleted'); }
                            catch (err) { notify.error(err.message); }
                            return;
                        }
                        const tp = data.templates[Number(v)];
                        if (!tp) return;
                        const have = new Set(seats.map(s => s.role.toLowerCase()));
                        const add = tp.roles.map(r => (typeof r === 'string' ? { role: r, section: guessSection(r) } : r)).filter(r => !have.has(r.role.toLowerCase()));
                        seats.push(...add.map(r => ({ role: r.role, section: r.section || guessSection(r.role), userId: null, status: 'asked', fee: null, note: '' })));
                        notify.success(add.length ? `${add.length} seat${add.length === 1 ? '' : 's'} added` : 'All seats of this template are already there');
                        ctx.rerender(); queueSave();
                        return;
                    }
                    const row = t.closest('[data-ei]');
                    if (!row) return;
                    const s = seats[Number(row.dataset.ei)];
                    if (t.dataset.ef === 'status') { s.status = t.value; ctx.rerender(); queueSave(); return; }
                    if (t.dataset.ef === 'role') { s.showAll = false; ctx.rerender(); return; }   // anderes Instrument → Personenliste neu filtern
                    if (t.dataset.ef === 'userId') {
                        let id = t.value;
                        if (id === SHOW_ALL) { s.showAll = true; ctx.rerender(); return; }
                        if (id === NEW_PERSON) {
                            const p = await newMusicianDialog(s);
                            if (p) { cands = [p, ...cands]; id = String(p.id); } else id = s.userId ? String(s.userId) : '';
                        }
                        const prev = s.userId;
                        s.userId = id ? Number(id) : null;
                        if (s.userId !== prev) {
                            s.payMethod = '';
                            const c = cand(s.userId);
                            // Nach dem Termin eingetragen = hat gespielt; vorher erst angefragt
                            if (s.userId && !prev) s.status = ctx.isPast() ? 'confirmed' : 'asked';
                            if (c?.last && (s.fee == null || s.fee === '') && !hasRate(s)) s.fee = c.last.fee;   // letzte Gage vorschlagen
                            if (c && !s.role && c.instrument && guessSection(c.instrument) === s.section) s.role = c.instrument;
                        }
                        ctx.rerender(); queueSave();
                    }
                });
                el.addEventListener('click', async (e) => {
                    const b = e.target.closest('[data-ens-act]');
                    if (!b || b.tagName === 'SELECT') return;
                    const act = b.dataset.ensAct;
                    if (act === 'sendmusic') {
                        e.preventDefault();
                        if (timer) save(); await chain;   // offene Platz-Änderungen erst speichern
                        (await import('/modale/PartsMailModal.js')).openPartsMail({ serviceId: ctx.serviceId });
                        return;
                    }
                    if (act === 'notes') {
                        e.preventDefault();
                        openPieceNotes({ serviceId: ctx.serviceId, pieces: servicePieces(ctx.serviceId), onSaved: (n) => { pnCount = n; ctx.rerender(); } });
                        return;
                    }
                    if (act === 'w9') {
                        e.preventDefault();
                        const s = seats[Number(b.closest('[data-ei]').dataset.ei)];
                        const c = cand(s.userId);
                        if (!c) return;
                        if (!canUseW9Vault()) { notify.info('Only the music director can add W-9 forms.'); return; }
                        openW9Dialog({ userId: c.id, name: c.name, onChange: (has) => { c.w9 = has; ctx.rerender(); } });
                        return;
                    }
                    if (act === 'add') {
                        e.preventDefault();
                        seats.push({ role: '', section: b.dataset.sec, userId: null, status: 'asked', fee: null, note: '' });
                        ctx.rerender();
                        box.querySelector(`[data-ei="${seats.length - 1}"] [data-ef="role"]`)?.focus();
                    }
                    if (act === 'del') {
                        e.preventDefault();
                        seats.splice(Number(b.closest('[data-ei]').dataset.ei), 1);
                        ctx.rerender(); queueSave();
                    }
                    if (act === 'note') {
                        e.preventDefault();
                        const row = b.closest('[data-ei]');
                        const inp = row.querySelector('[data-ef="note"]');
                        noteOpen.add(seats[Number(row.dataset.ei)]);
                        inp.hidden = false; inp.focus();
                    }
                });
            });
        },
    };
}
