/**
 * /modules/Services/SingerRequests.js — „🎤 Singers" bei Sondermessen mit Badge (z. B. Brass), seit 31.10.2026.
 * Zusatzsänger anfragen und den Überblick behalten: je Person ⏳ Asked / ✗ Not available / ✓ Yes,
 * nach Stimmen gruppiert mit Zählern. Kandidaten = aktive Kantoren und Aushilfen mit Stimme, ohne Section
 * Leader (Nutzerwunsch 31.10.2026); weitere Personen lassen sich dazunehmen. Anfrage-Mail an eine oder mehrere Personen ({first} = Vorname).
 * Gespeichert in ServiceRequests mit Role 'singer' (api/service-requests.php) — trägt nichts in die
 * Besetzung oder Abrechnung ein. 💬 je Person (seit 21.11.2026) öffnet die Nachrichten-App mit dem
 * vorbereiteten Text (iMessage/SMS vom eigenen Gerät) und setzt „⏳ Asked", falls noch kein Status da ist.
 */
import { notify } from '/src/core/notifications.js';
import { escapeHtml as esc } from '/src/core/utils.js';
import { formatDay, weekdayOrNone } from '/src/core/parish-time.js';
import { modalManager } from '/src/components/modal-manager.js';
import { dataService } from '/src/core/data-service.js';
import { authService } from '/src/core/auth-service.js';
import { isSectionLeader, isKantor, isSubstitute, isActive } from '/src/core/user-roles.js';
import { openText, phoneForText } from '/src/core/text-message.js';

const API = '/api/service-requests.php';
const ROLE = 'singer';
const STATUS = {
    asked: ['⏳ Asked', 'req-asked'],
    declined: ['✗ Not available', 'req-declined'],
    accepted: ['✓ Yes', 'req-accepted'],
};
/** VoiceID 1–8 = S1,S2,A1,A2,T1,T2,B1,B2 */
const VOICES = [['Soprano', [1, 2]], ['Alto', [3, 4]], ['Tenor', [5, 6]], ['Bass', [7, 8]]];
const VOICE_SHORT = { 1: 'S1', 2: 'S2', 3: 'A1', 4: 'A2', 5: 'T1', 6: 'T2', 7: 'B1', 8: 'B2' };
const WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

async function post(body) {
    const r = await fetch(API, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
    return d;
}

/** „11am" / „7:30pm" */
function shortTime(hhmm) {
    const [h, m] = String(hhmm || '').split(':').map(Number);
    if (!Number.isFinite(h)) return '';
    return `${(h % 12) || 12}${m ? `:${String(m).padStart(2, '0')}` : ''}${h < 12 ? 'am' : 'pm'}`;
}
/** „Sun, Nov 22 @ 10:15am" */
function when(datum, uhrzeit) {
    const d = String(datum || '').slice(0, 10);
    const wd = WEEKDAY[weekdayOrNone(d)] || '';
    return `${wd ? `${wd}, ` : ''}${formatDay(d, 'short')}${uhrzeit ? ` @ ${shortTime(uhrzeit)}` : ''}`;
}

/** Zähler „✓2 · ⏳1 · ✗3" für den Knopf in der Liste */
export function singerSummary(requests) {
    const n = { accepted: 0, asked: 0, declined: 0 };
    for (const r of requests.values()) if (n[r.status] !== undefined) n[r.status]++;
    return n;
}

/**
 * @param {object} service  Eintrag aus state.services (Messe mit Badge)
 * @param {{ requests: Map, rehearsal?: object|null, onChange: Function }} ctx
 */
export function openSingerRequestsDialog(service, ctx) {
    let requests = new Map(ctx.requests);
    let users = [];            // alle aktiven Benutzer (normalisiert)
    let extra = new Set();     // dazugenommene Personen (keine Aushilfen)
    let picked = new Set();    // angehakt für eine gemeinsame Anfrage-Mail
    let composing = false;
    let showDeclined = false;  // „Not available“ ist standardmäßig ausgeblendet (Nutzerwunsch 31.10.2026)
    let signature = '';
    let loaded = false;
    const el = document.createElement('div');
    el.className = 'mm-modal req-modal sreq-modal';
    document.body.appendChild(el);
    let closed = false;
    const close = () => { if (closed) return; closed = true; try { modalManager.close(el); } catch { /* schon zu */ } el.remove(); };
    modalManager.open(el, { closeOnBackdrop: false, closeOnEsc: true, onClose: close });

    Promise.all([
        dataService.load('Benutzer').catch(() => []),
        import('/src/core/email-signature.js').then(m => m.getSignature()).catch(() => ''),
    ]).then(([list, sig]) => {
        users = (list || []).map(u => {
            const f = u.fields || u;
            return {
                id: String(f.BenutzerID ?? u.id ?? f.id), first: f.Vorname || '', name: `${f.Vorname || ''} ${f.Nachname || ''}`.trim(),
                last: f.Nachname || '', email: f.Email || '', phone: phoneForText(f.Phone || f.Telefon), voice: Number(f.VoiceID) || 0, sub: isSubstitute(f),
                cantor: isKantor(f), sl: isSectionLeader(f), active: isActive(f),
                notes: f.SubstituteNotes || '', heard: !!f.SubHeardAt,
            };
        }).filter(u => u.active && u.name);
        signature = sig || '';
        loaded = true;
        draw();
    });

    const byId = (id) => users.find(u => u.id === String(id));
    /** Kantoren + Aushilfen mit Stimme (ohne Section Leader) + wer schon einen Status hat + dazugenommene */
    const candidates = () => users.filter(u => (!u.sl && (u.cantor || (u.sub && u.voice >= 1 && u.voice <= 8))) || requests.has(u.id) || extra.has(u.id));
    const ORDER = { accepted: 0, asked: 1, undefined: 2, declined: 3 };

    const occasion = () => service.feast || 'Mass';
    const prefill = () => {
        const me = authService.getUser?.() || {};
        const reh = ctx.rehearsal ? `\nDress rehearsal: ${when(ctx.rehearsal.datum, ctx.rehearsal.uhrzeit)}${service.warmUp ? `, warm-up ${shortTime(service.warmUp)} before Mass` : ''}.` : '';
        return {
            subject: `${occasion()} ${when(service.datum, service.uhrzeit)} – extra singers`,
            body: `Hi {first},\nfor ${occasion()} on ${when(service.datum, service.uhrzeit)}${service.badge ? ` we have ${service.badge.toLowerCase()} and` : ''} I'm looking for a few extra singers.\nWould you be available to sing with us?${reh}`
                + (signature ? '' : `\n\nBest\n${me.vorname || ''}`),
        };
    };

    /** Text für die Nachrichten-App: Anfrage-Text mit Vornamen, kurzer Gruß statt Signatur. */
    const textFor = (u) => {
        const me = (authService.getUser?.() || {}).vorname || '';
        const b = prefill().body.replaceAll('{first}', u.first || u.name).trim().replace(/\n+Best\n[^\n]*$/, '');
        return me ? `${b}\n– ${me}` : b;
    };

    const row = (u) => {
        const r = requests.get(u.id);
        const [chip, cls] = r ? STATUS[r.status] || ['', ''] : ['', ''];
        return `<tr data-uid="${u.id}" class="${cls}">
            <td class="sreq-pick"><input type="checkbox" data-pick ${picked.has(u.id) ? 'checked' : ''} ${u.email ? '' : 'disabled title="No email address"'}></td>
            <td><span class="req-name" title="${esc(u.notes)}">${esc(u.name)}</span>${u.phone ? ` <button type="button" class="req-text" data-text title="Text ${esc(u.name)} (opens Messages)">💬</button>` : ''} <span class="sreq-voice">${VOICE_SHORT[u.voice] || ''}</span>${u.heard ? ' <span class="sreq-heard" title="Heard them sing">👂</span>' : ''}${u.cantor ? ' <span class="sreq-voice">cantor</span>' : u.sub ? '' : ' <span class="sreq-voice">choir</span>'}</td>
            <td>${chip ? `<span class="req-chip ${cls}">${chip}</span>${r.via === 'email' ? ' <span class="req-via" title="Answered by email">✉</span>' : ''}` : '<span class="req-none">—</span>'}</td>
            <td class="req-actions">
                <button type="button" data-set="asked" title="Asked, waiting for an answer">⏳</button>
                <button type="button" data-set="declined" title="Not available">✗</button>
                <button type="button" data-set="accepted" title="Said yes">✓</button>
                ${r ? '<button type="button" data-set="" title="Clear">⌫</button>' : ''}
            </td></tr>`;
    };

    const draw = () => {
        const all = candidates();
        const groups = VOICES.map(([label, ids]) => [label, all.filter(u => ids.includes(u.voice))]);
        const noVoice = all.filter(u => !(u.voice >= 1 && u.voice <= 8));
        if (noVoice.length) groups.push(['No voice set', noVoice]);
        const sortKey = (u) => `${ORDER[requests.get(u.id)?.status]}|${u.last}|${u.first}`;
        const count = (list, st) => list.filter(u => requests.get(u.id)?.status === st).length;
        const summary = groups.filter(([, l]) => l.length).map(([label, l]) => {
            const y = count(l, 'accepted'), a = count(l, 'asked'), d = count(l, 'declined');
            return `<span class="sreq-sum"><strong>${esc(label)}</strong> <span class="sreq-y">✓${y}</span>${a ? ` <span class="sreq-a">⏳${a}</span>` : ''}${d ? ` <span class="sreq-d">✗${d}</span>` : ''}</span>`;
        }).join('');
        const isOut = (u) => requests.get(u.id)?.status === 'declined';
        const declinedTotal = all.filter(isOut).length;
        const body = groups.map(([label, l]) => [label, showDeclined ? l : l.filter(u => !isOut(u))]).filter(([, l]) => l.length).map(([label, l]) =>
            `<tr class="sreq-group"><td colspan="4">${esc(label)}</td></tr>` + [...l].sort((a, b) => sortKey(a).localeCompare(sortKey(b))).map(row).join('')).join('');
        // Weitere Personen (z. B. Chormitglieder, Ehemalige) dazunehmen
        const shown = new Set(all.map(u => u.id));
        const others = users.filter(u => !shown.has(u.id)).sort((a, b) => `${a.last} ${a.first}`.localeCompare(`${b.last} ${b.first}`));
        const pre = composing ? prefill() : null;
        const pickedPeople = [...picked].map(byId).filter(Boolean);
        el.innerHTML = `
            <div class="req-hd">
                <div><div class="req-title">🎤 Extra singers</div>
                    <div class="req-sub">${esc(occasion())} · ${esc(when(service.datum, service.uhrzeit))}${service.badge ? ` · ${esc(service.badge)}` : ''}${ctx.rehearsal ? ` · dress rehearsal ${esc(when(ctx.rehearsal.datum, ctx.rehearsal.uhrzeit))}` : ''}</div></div>
                <button type="button" class="req-x" data-close aria-label="Close" title="Close (Esc)">×</button>
            </div>
            ${loaded ? `
            <div class="sreq-summary">${summary || '<span class="req-none">No singers yet</span>'}</div>
            <div class="req-body"${composing ? ' hidden' : ''}>
                <table class="data-table req-table"><thead><tr><th></th><th>Name</th><th>Status</th><th></th></tr></thead><tbody>${body}</tbody></table>
            </div>
            <div class="sreq-tools">
                <select class="field-input" data-add><option value="">+ Add someone else…</option>${others.map(u => `<option value="${u.id}">${esc(u.name)}${VOICE_SHORT[u.voice] ? ` (${VOICE_SHORT[u.voice]})` : ''}</option>`).join('')}</select>
                ${declinedTotal ? `<button type="button" class="sreq-toggle" data-toggle-declined>${showDeclined ? 'Hide' : 'Show'} ${declinedTotal} not available</button>` : ''}
                <span class="sreq-spacer"></span>
                ${picked.size ? '<button type="button" class="btn btn-secondary" data-unpick>Clear selection</button>' : ''}
                <button type="button" class="btn btn-primary" data-compose ${picked.size ? '' : 'disabled title="Tick the singers you want to ask"'}>✉ Ask ${picked.size || ''} selected</button>
            </div>` : '<div class="req-tip">Loading…</div>'}
            ${composing ? `
            <div class="req-send">
                <div class="req-send-hd"><strong>Request to ${pickedPeople.length} singer${pickedPeople.length === 1 ? '' : 's'}</strong> <span class="req-to">${esc(pickedPeople.map(u => u.name).join(', '))}</span></div>
                <label class="req-lbl">Subject<input type="text" class="field-input" data-subj value="${esc(pre.subject)}"></label>
                <label class="req-lbl">Message <span class="req-to">— {first} becomes each first name, every singer gets their own email</span><textarea class="field-input" rows="6" data-body>${esc(pre.body)}</textarea></label>
                ${signature ? `<div class="req-sig"><div class="req-sig-hd">+ your signature</div>${signature}</div>` : ''}
                <label class="req-check"><input type="checkbox" data-buttons checked> Add “Yes, I can” / “Sorry, I can't” buttons — the answer lands here automatically</label>
                <div class="req-send-ft">
                    <button type="button" class="btn btn-secondary" data-cancel>Cancel</button>
                    <button type="button" class="btn btn-primary" data-send>Send ${pickedPeople.length} email${pickedPeople.length === 1 ? '' : 's'}</button>
                </div>
            </div>` : ''}`;
        if (composing) setTimeout(() => el.querySelector('[data-body]')?.focus(), 30);
    };

    const refresh = async () => {
        await ctx.onChange?.();
        const r = await fetch(`${API}?action=list`, { credentials: 'same-origin' }).then(x => x.json()).catch(() => ({}));
        requests = new Map((r.requests || []).filter(x => String(x.DiensteID) === String(service.id) && x.Role === ROLE)
            .map(x => [String(x.BenutzerID), { status: x.Status, via: x.RespondedVia }]));
        draw();
    };

    el.addEventListener('change', (e) => {
        const pk = e.target.closest('[data-pick]');
        if (pk) { const id = pk.closest('tr').dataset.uid; pk.checked ? picked.add(id) : picked.delete(id); draw(); return; }
        const add = e.target.closest('[data-add]');
        if (add && add.value) { extra.add(add.value); draw(); }
    });

    el.addEventListener('click', async (e) => {
        if (e.target.closest('[data-close]')) { close(); return; }
        // 💬 vor jedem await: die Nachrichten-App öffnet nur direkt aus dem Klick heraus
        const tx = e.target.closest('[data-text]');
        if (tx) {
            const u = byId(tx.closest('tr').dataset.uid);
            if (!u || !openText(u.phone, textFor(u))) { notify.error('No phone number'); return; }
            if (!requests.has(u.id)) post({ action: 'set', serviceId: service.id, role: ROLE, userId: Number(u.id), status: 'asked' }).then(refresh).catch(err => notify.error(err.message));
            return;
        }
        if (e.target.closest('[data-toggle-declined]')) { showDeclined = !showDeclined; draw(); return; }
        if (e.target.closest('[data-cancel]')) { composing = false; draw(); return; }
        if (e.target.closest('[data-unpick]')) { picked = new Set(); composing = false; draw(); return; }
        if (e.target.closest('[data-compose]')) {
            // Anfrage-Mails gehen vom eigenen Google-Konto — ohne Verbindung erst verbinden
            if (!(await import('/src/core/google-sending.js')).ensureGoogleSending()) return;
            composing = true; draw(); return;
        }
        const setBtn = e.target.closest('[data-set]');
        if (setBtn) {
            const uid = setBtn.closest('tr').dataset.uid;
            if (setBtn.dataset.set === 'declined') picked.delete(uid);   // wer nicht kann, fällt auch aus der Mail-Auswahl
            try { await post({ action: 'set', serviceId: service.id, role: ROLE, userId: Number(uid), status: setBtn.dataset.set || null }); await refresh(); }
            catch (err) { notify.error(err.message); }
            return;
        }
        const send = e.target.closest('[data-send]');
        if (send && picked.size) {
            send.disabled = true; send.textContent = 'Sending…';
            try {
                const r = await post({ action: 'send', serviceId: service.id, role: ROLE, userIds: [...picked].map(Number),
                    subject: el.querySelector('[data-subj]').value, body: el.querySelector('[data-body]').value,
                    buttons: el.querySelector('[data-buttons]').checked });
                if (!r.sent) throw new Error(r.skipped?.join(', ') || 'Not sent');
                notify.success(`${r.sent} request${r.sent === 1 ? '' : 's'} sent${r.skipped?.length ? ` — not sent: ${r.skipped.join(', ')}` : ''}`);
                composing = false; picked = new Set();
                await refresh();
            } catch (err) {
                send.disabled = false; send.textContent = 'Send';
                const gs = await import('/src/core/google-sending.js');
                if (gs.isGoogleSendingError(err.message)) gs.ensureGoogleSending('Your Google connection has expired or was removed — the request was not sent.');
                else notify.error(err.message);
            }
        }
    });
    draw();
}
