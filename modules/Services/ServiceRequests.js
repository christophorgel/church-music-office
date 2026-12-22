/**
 * /modules/Services/ServiceRequests.js — „📞 Requests" an Hochzeiten/Beerdigungen (seit 30.09.2026).
 * Je Person ein Status (⏳ Asked / ✗ Declined / ✓ Yes) und „Assign" für Zusagen — das setzt die normale
 * Auswahl in der Liste (inkl. Funeral-Benachrichtigung). Klick auf einen Namen öffnet eine vorformulierte
 * Anfrage-Mail (änderbar, mit Signatur aus dem Profil, optional mit „Yes, I can" / „Sorry, I can't").
 * 💬 neben dem Namen (seit 21.11.2026) öffnet stattdessen die Nachrichten-App (iMessage/SMS vom eigenen Gerät)
 * mit vorbereitetem Text und setzt „⏳ Asked", falls noch kein Status da ist (src/core/text-message.js).
 * Server: api/service-requests.php, Antworten: api/service-request-respond.php.
 */
import { notify } from '/src/core/notifications.js';
import { escapeHtml as esc } from '/src/core/utils.js';
import { formatDay } from '/src/core/parish-time.js';
import { modalManager } from '/src/components/modal-manager.js';
import { dataService } from '/src/core/data-service.js';
import { authService } from '/src/core/auth-service.js';
import { ritualByServiceType } from '/src/core/rituals.js';
import { openText, phoneForText } from '/src/core/text-message.js';

const API = '/api/service-requests.php';
const STATUS = {
    asked: ['⏳ Asked', 'req-asked'],
    declined: ['✗ Declined', 'req-declined'],
    accepted: ['✓ Yes', 'req-accepted'],
};

async function post(body) {
    const r = await fetch(API, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
    return d;
}

const kindOf = (s) => ritualByServiceType(s.typCode)?.label || (Number(s.typCode) === 1 ? 'Mass' : 'Service');
/** „Oct 10" */
const shortDate = (iso) => formatDay(String(iso ?? '').slice(0, 10), 'short');
/** „11am" / „1:30pm" */
function shortTime(hhmm) {
    const [h, m] = String(hhmm || '').split(':').map(Number);
    if (!Number.isFinite(h)) return '';
    return `${(h % 12) || 12}${m ? `:${String(m).padStart(2, '0')}` : ''}${h < 12 ? 'am' : 'pm'}`;
}

/**
 * @param {object} service  Eintrag aus state.services
 * @param {'cantor'|'organist'} role
 * @param {{ people: {id,name,email?}[], requests: Map, onChange: Function }} ctx
 */
export function openRequestsDialog(service, role, ctx) {
    const label = role === 'organist' ? 'Organist' : 'Cantor';
    const assignedId = role === 'organist' ? service.organistId : service.kantorId;
    let requests = new Map(ctx.requests);
    let composeFor = null;   // Person, für die gerade die Anfrage-Mail offen ist
    let signature = '';
    let emails = new Map();
    const el = document.createElement('div');
    el.className = 'mm-modal req-modal';
    document.body.appendChild(el);
    let closed = false;
    const close = () => { if (closed) return; closed = true; try { modalManager.close(el); } catch { /* schon zu */ } el.remove(); };
    modalManager.open(el, { closeOnBackdrop: false, closeOnEsc: true, onClose: close });

    // E-Mail-Adressen (für die Anzeige im Formular) und die eigene Signatur
    Promise.all([
        dataService.load('Benutzer').catch(() => []),
        import('/src/core/email-signature.js').then(m => m.getSignature()).catch(() => ''),
    ]).then(([users, sig]) => {
        emails = new Map((users || []).map(u => { const f = u.fields || u; return [String(f.BenutzerID ?? u.id ?? f.id), { email: f.Email || '', first: f.Vorname || '', phone: f.Phone || f.Telefon || '' }]; }));
        signature = sig || '';
        draw();   // 💬 erscheint erst mit den Telefonnummern
    });

    const prefill = (p) => {
        const first = emails.get(String(p.id))?.first || p.name.split(' ')[0];
        const kind = kindOf(service).toLowerCase();
        const when = `${shortDate(service.datum)}${service.uhrzeit ? ` @ ${shortTime(service.uhrzeit)}` : ''}`;
        const me = authService.getUser?.() || {};
        return {
            subject: `${kindOf(service)} ${when} – ${role}?`,
            body: `Hi ${first},\nI have an upcoming ${kind} on ${when}.\nWould you be available to fill in as ${role}?`
                + (signature ? '' : `\n\nBest\n${me.vorname || ''}`),
        };
    };

    /** Text für die Nachrichten-App: Mail-Text ohne Betreff, mit kurzem Gruß statt Signatur. */
    const textFor = (p, body) => {
        const me = (authService.getUser?.() || {}).vorname || '';
        const b = String(body ?? prefill(p).body).trim().replace(/\n+Best\n[^\n]*$/, '');
        return me ? `${b}\n– ${me}` : b;
    };
    const hasPhone = (p) => !!phoneForText(emails.get(String(p.id))?.phone);
    const textPerson = (p, body) => {
        if (!openText(emails.get(String(p.id))?.phone, textFor(p, body))) { notify.error(`No phone number for ${p.name}`); return; }
        // Noch kein Status → „Asked" (die Antwort trägt man wie gewohnt mit ✗/✓ ein)
        if (!requests.has(String(p.id))) post({ action: 'set', serviceId: service.id, role, userId: Number(p.id), status: 'asked' }).then(refresh).catch(err => notify.error(err.message));
    };

    const draw = () => {
        // Wer in einer festen Sperrzeit ist (Benutzer → Cantor availability → Busy times), fehlt ganz —
        // außer er ist schon eingetragen oder hat bereits einen Anfrage-Status.
        const rows = ctx.people.filter(p => !ctx.hidden?.(p) || requests.has(String(p.id)) || String(p.id) === String(assignedId)).map(p => {
            const r = requests.get(String(p.id));
            const [chip, cls] = r ? STATUS[r.status] || ['', ''] : ['', ''];
            const isAssigned = String(p.id) === String(assignedId);
            const na = ctx.unavailable?.(p) || '';   // Cantor availability (Benutzerformular)
            return `<tr data-uid="${p.id}" class="${cls}${na ? ' req-na' : ''}${composeFor && String(composeFor.id) === String(p.id) ? ' is-open' : ''}">
                <td><button type="button" class="req-name" data-compose title="Write a request email to ${esc(p.name)}">${esc(p.name)}</button>${hasPhone(p) ? ` <button type="button" class="req-text" data-text title="Text ${esc(p.name)} (opens Messages)">💬</button>` : ''}${isAssigned ? ' <span class="req-assigned">assigned</span>' : ''}</td>
                <td>${chip ? `<span class="req-chip ${cls}">${chip}</span>${r.via === 'email' ? ' <span class="req-via" title="Answered by email">✉</span>' : ''}` : na ? `<span class="req-na-chip">${esc(na)}</span>` : '<span class="req-none">—</span>'}</td>
                <td class="req-actions">
                    <button type="button" data-set="asked" title="Asked, waiting for an answer">⏳</button>
                    <button type="button" data-set="declined" title="Declined">✗</button>
                    <button type="button" data-set="accepted" title="Said yes">✓</button>
                    ${r ? '<button type="button" data-set="" title="Clear">⌫</button>' : ''}
                    ${r?.status === 'accepted' && !isAssigned ? `<button type="button" class="req-assign" data-assign title="Enter as ${label.toLowerCase()} for this service">Assign</button>` : ''}
                </td></tr>`;
        }).join('');
        const p = composeFor;
        const pre = p ? prefill(p) : null;
        const to = p ? emails.get(String(p.id))?.email : '';
        el.innerHTML = `
            <div class="req-hd">
                <div><div class="req-title">📞 ${label} requests</div>
                    <div class="req-sub">${esc(kindOf(service))} · ${esc(formatDay(service.datum))}${service.uhrzeit ? ` · ${esc(shortTime(service.uhrzeit))}` : ''}${service.feast && service.feast !== kindOf(service) ? ` · ${esc(service.feast)}` : ''}</div></div>
                <button type="button" class="req-x" data-close aria-label="Close" title="Close (Esc)">×</button>
            </div>
            <div class="req-tip">Click a name to write a request email, or 💬 to send a text from your phone or Mac.</div>
            <div class="req-body">
                <table class="data-table req-table"><thead><tr><th>Name</th><th>Status</th><th></th></tr></thead><tbody>${rows}</tbody></table>
            </div>
            ${p ? `
            <div class="req-send">
                <div class="req-send-hd"><strong>Request to ${esc(p.name)}</strong>${to ? ` <span class="req-to">&lt;${esc(to)}&gt;</span>` : ' <span class="req-to req-warn">no email address</span>'}</div>
                <label class="req-lbl">Subject<input type="text" class="field-input" data-subj value="${esc(pre.subject)}"></label>
                <label class="req-lbl">Message<textarea class="field-input" rows="6" data-body>${esc(pre.body)}</textarea></label>
                ${signature ? `<div class="req-sig"><div class="req-sig-hd">+ your signature</div>${signature}</div>` : ''}
                <label class="req-check"><input type="checkbox" data-buttons checked> Add “Yes, I can” / “Sorry, I can't” buttons — the answer lands here automatically</label>
                <div class="req-send-ft">
                    <button type="button" class="btn btn-secondary" data-cancel>Cancel</button>
                    ${hasPhone(p) ? '<button type="button" class="btn btn-secondary" data-text-compose title="Open Messages with this text instead of sending an email">💬 Text instead</button>' : ''}
                    <button type="button" class="btn btn-primary" data-send ${to ? '' : 'disabled'}>Send</button>
                </div>
            </div>` : ''}`;
        if (p) setTimeout(() => el.querySelector('[data-body]')?.focus(), 30);
    };
    const refresh = async () => {
        await ctx.onChange?.();
        const r = await fetch(`${API}?action=list`, { credentials: 'same-origin' }).then(x => x.json()).catch(() => ({}));
        requests = new Map((r.requests || []).filter(x => String(x.DiensteID) === String(service.id) && x.Role === role)
            .map(x => [String(x.BenutzerID), { status: x.Status, via: x.RespondedVia }]));
        draw();
    };

    el.addEventListener('click', async (e) => {
        if (e.target.closest('[data-close]')) { close(); return; }
        if (e.target.closest('[data-cancel]')) { composeFor = null; draw(); return; }
        // 💬 vor jedem await: die Nachrichten-App öffnet nur direkt aus dem Klick heraus
        const tx = e.target.closest('[data-text]');
        if (tx) { const p = ctx.people.find(x => String(x.id) === tx.closest('tr').dataset.uid); if (p) textPerson(p); return; }
        if (e.target.closest('[data-text-compose]') && composeFor) {
            const p = composeFor, body = el.querySelector('[data-body]').value;
            composeFor = null; textPerson(p, body); draw(); return;
        }
        const cp = e.target.closest('[data-compose]');
        // Anfrage-Mails gehen vom eigenen Google-Konto — ohne Verbindung erst verbinden
        if (cp && !(await import('/src/core/google-sending.js')).ensureGoogleSending()) return;
        if (cp) { composeFor = ctx.people.find(x => String(x.id) === cp.closest('tr').dataset.uid) || null; draw(); return; }
        const setBtn = e.target.closest('[data-set]');
        if (setBtn) {
            const uid = setBtn.closest('tr').dataset.uid;
            try { await post({ action: 'set', serviceId: service.id, role, userId: Number(uid), status: setBtn.dataset.set || null }); await refresh(); }
            catch (err) { notify.error(err.message); }
            return;
        }
        if (e.target.closest('[data-assign]')) {
            // Über die normale Auswahl in der Liste eintragen — gleiche Speicherung und Benachrichtigungen
            const uid = e.target.closest('tr').dataset.uid;
            const sel = document.querySelector(`.${role === 'organist' ? 'organist' : 'cantor'}-select[data-id="${service.id}"]`);
            if (!sel) { notify.error('Please open the month of this service in the list first.'); return; }
            sel.value = uid;
            sel.dispatchEvent(new Event('change', { bubbles: true }));
            close();
            return;
        }
        const send = e.target.closest('[data-send]');
        if (send && composeFor) {
            send.disabled = true; send.textContent = 'Sending…';
            try {
                const r = await post({ action: 'send', serviceId: service.id, role, userIds: [Number(composeFor.id)],
                    subject: el.querySelector('[data-subj]').value, body: el.querySelector('[data-body]').value,
                    buttons: el.querySelector('[data-buttons]').checked });
                if (!r.sent) throw new Error(r.skipped?.join(', ') || 'Not sent');
                notify.success(`Request sent to ${composeFor.name}`);
                composeFor = null;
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
