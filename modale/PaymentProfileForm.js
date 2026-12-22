/**
 * /modale/PaymentProfileForm.js
 * Zahlungsprofil einer Person (PayrollProfiles + PayRates) — Reiter „Payment" im Benutzerformular
 * (modale/UserEditForm.js). Vorher eigener Editor unter Timesheets → People & payment; dort ist
 * jetzt nur noch die Übersicht (29.09.2026). Server: api/timesheets.php (profile / profile_save, Admin).
 *
 * Leerer Zahlungsweg = Volunteer: keine Stundenzettel, keine Check Requests.
 * Sätze: je Lohnart (Code) ein fester Satz dieser Person; leer = Standardsatz des Codes (seit 09.10.2026).
 */
import { escapeHtml as esc } from '/src/core/utils.js';

const API = '/api/timesheets.php';
/** Anzeige eines Codes: „207920 — Section Leader", ohne Nummer nur die Bezeichnung. */
const codeText = (c) => (c ? (c.PayrollCode ? `${c.PayrollCode} — ${c.Label}` : c.Label) : '');
const money = (v) => '$' + Number(v).toFixed(2);

/** Profil + Auswahllisten laden. */
export async function loadPaymentProfile(userId) {
    const res = await fetch(`${API}?action=profile&userId=${encodeURIComponent(userId)}`, { credentials: 'same-origin' });
    const d = await res.json().catch(() => ({}));
    if (!res.ok || d.success === false) throw new Error(d.error || `HTTP ${res.status}`);
    return d;
}

/** Felder rendern (Beschriftungen wie im Benutzerformular). */
export function renderPaymentFields(data) {
    if (data.scope === 'none') return '<span class="uef-empty">Payment is managed by the music director.</span>';
    if (data.scope === 'leader') return renderLeaderFields(data);
    const p = data.profile || {};
    const codes = data.codes || [];
    const byKey = (key) => codes.find(c => c.Code === key);
    const field = (label, inner, wide = false) => `<div class="uef-field${wide ? ' uef-field--wide' : ''}"><label class="uef-label">${label}</label>${inner}</div>`;
    const input = (key, type = 'text', extra = '') => `<input type="${type}" class="uef-input" data-pp="${key}" value="${esc(p[key] ?? '')}" ${extra}>`;
    // Sätze je Lohnart: aktive Codes, die diese Person sehen darf (allgemeine + eigene), dazu alte mit eigenem Satz
    const own = p.Rates || {};
    const rateRows = codes.filter(c => Number(c.Active) || own[c.Code] !== undefined).map(c => {
        const def = c.Rate !== null && c.Rate !== undefined ? money(c.Rate) : '—';   // Platzhalter = Standardsatz des Codes
        return `<tr${Number(c.Active) ? '' : ' class="uef-rate-off"'}>
            <td class="uef-rate-no">${c.PayrollCode ? esc(c.PayrollCode) : '<span class="uef-pending" title="The parish has not assigned a payroll code yet">pending</span>'}</td>
            <td>${esc(c.Label)}${c.BenutzerID ? ' <small class="uef-hint">(only this person)</small>' : ''}${Number(c.Active) ? '' : ' <small class="uef-hint">(no longer in use)</small>'}</td>
            <td class="uef-rate-per">${c.RateType === 'hour' ? 'per hour' : 'per event'}</td>
            <td><input type="number" step="0.01" min="0" class="uef-input uef-rate" data-pp-rate="${esc(c.Code)}" value="${own[c.Code] !== undefined ? esc(own[c.Code]) : ''}" placeholder="${esc(def)}"></td>
        </tr>`;
    }).join('');
    // Bezahlung je Gruppe (ChoirMembers.PayRole) — seit 30.09.2026 hier statt in der Chor-Liste
    const GROUP_PAY = [['', 'Volunteer (not paid)'], ['cantor', 'Paid – cantor rate'], ['ensemble', 'Paid – ensemble rate'], ['service_cantor', 'Cantor of the Mass (paid as cantor)']];
    const groupRows = (p.GroupPay || []).map(g => field(esc(g.ChoirName || 'Group'), `
        <select class="uef-input" data-pp-group="${esc(g.id)}">${GROUP_PAY.map(([v, l]) => `<option value="${v}" ${String(g.PayRole || '') === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`)).join('');
    const staff = (p.ChoirStaff || []).map(cs => `<div>${esc(data.choirFunctions?.[cs.Function] || cs.Function)}, ${esc(cs.ChoirName || 'choir')}${cs.Code ? ` — ${esc(codeText(byKey(cs.Code)) || cs.Code)}` : ''}</div>`).join('');
    return `
        <div class="uef-block">
            <span class="uef-block-title">How this person is paid</span>
            <div class="uef-grid">
                ${field('Payment method', `<select class="uef-input" data-pp="PayMethod">
                    <option value="">— none: volunteer (no timesheet, no check request) —</option>
                    ${Object.entries(data.methods || {}).map(([k, m]) => `<option value="${esc(k)}" ${p.PayMethod === k ? 'selected' : ''}>${esc(m.label)}</option>`).join('')}
                </select>`, true)}
                ${field('Valid from', input('ActiveFrom', 'date'))}
                ${field('Valid until', input('ActiveUntil', 'date'))}
                ${field('Employer (if employed elsewhere)', input('Employer', 'text', 'placeholder="e.g. Christ Cathedral"'))}
                ${field('Name for accounting (if different)', input('LegalName'))}
            </div>
        </div>
        <div class="uef-block">
            <span class="uef-block-title">Rates</span>
            <small class="uef-hint">The same rates as in the Employee Database — a change here shows there and the other way round. Every service, rehearsal and event on the timesheet is paid with one of these rates. Empty = not paid at this rate. “pending” = the parish has not assigned a code number yet.</small>
            <table class="uef-rates">
                <thead><tr><th>Code</th><th>Description</th><th>Per</th><th>Rate ($)</th></tr></thead>
                <tbody>${rateRows || '<tr><td colspan="4"><span class="uef-empty">No codes</span></td></tr>'}</tbody>
            </table>
        </div>
        <div class="uef-block">
            <span class="uef-block-title">Paid per group</span>
            <small class="uef-hint">For ensembles that pay per service (e.g. Parish Ensemble). Section Leaders are paid through their role.</small>
            <div class="uef-grid">${groupRows || '<span class="uef-empty">Not in any group</span>'}</div>
        </div>
        <div class="uef-block">
            <span class="uef-block-title">Leads choirs</span>
            <small class="uef-hint">Set in Choirs → Edit. Every rehearsal and service of the choir goes on the timesheet.</small>
            <div class="uef-pp-staff">${staff || '<span class="uef-empty">None</span>'}</div>
        </div>
        <div class="uef-block">
            ${field('Notes', `<textarea class="uef-input" rows="2" data-pp="Notes">${esc(p.Notes || '')}</textarea>`, true)}
        </div>`;
}

/** Ansicht des Gruppenleiters (seit 25.10.2026): nur allgemeine Angaben und „Paid per group" seiner Gruppen. */
function renderLeaderFields(data) {
    const p = data.profile || {};
    const ro = data.locked ? 'disabled' : '';
    const field = (label, inner, wide = false) => `<div class="uef-field${wide ? ' uef-field--wide' : ''}"><label class="uef-label">${label}</label>${inner}</div>`;
    const input = (key, type = 'text', extra = '') => `<input type="${type}" class="uef-input" data-pp="${key}" value="${esc(p[key] ?? '')}" ${ro} ${extra}>`;
    const GROUP_PAY = [['', 'Volunteer (not paid)'], ['ensemble', 'Paid – ensemble rate']];
    const OTHER = { cantor: 'Paid – cantor rate', service_cantor: 'Cantor of the Mass (paid as cantor)' };
    const groupRows = (p.GroupPay || []).map(g => {
        const cur = String(g.PayRole || '');
        const opts = OTHER[cur] ? [[cur, OTHER[cur]], ...GROUP_PAY] : GROUP_PAY;
        return field(esc(g.ChoirName || 'Group'), `
        <select class="uef-input" data-pp-group="${esc(g.id)}" ${OTHER[cur] ? 'disabled' : ''}>${opts.map(([v, l]) => `<option value="${v}" ${cur === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`);
    }).join('');
    return `
        <div class="uef-block">
            <span class="uef-block-title">How this person is paid</span>
            ${data.locked ? '<small class="uef-hint">This person is paid through payroll (timesheet). Only the music director can change this.</small>' : '<small class="uef-hint">Paid ensemble members get a check request every pay period, which you request in Check Requests. The music director is notified of every change here.</small>'}
            <div class="uef-grid">
                ${field('Payment method', `<select class="uef-input" data-pp="PayMethod" ${ro}>
                    <option value="">— none: volunteer (no check request) —</option>
                    ${Object.entries(data.methods || {}).map(([k, m]) => `<option value="${esc(k)}" ${p.PayMethod === k ? 'selected' : ''}>${esc(m.label)}</option>`).join('')}
                </select>`, true)}
                ${field('Valid from', input('ActiveFrom', 'date'))}
                ${field('Valid until', input('ActiveUntil', 'date'))}
                ${field('Employer (if employed elsewhere)', input('Employer', 'text', 'placeholder="e.g. Christ Cathedral"'))}
                ${field('Name for accounting (if different)', input('LegalName'))}
            </div>
        </div>
        <div class="uef-block">
            <span class="uef-block-title">Paid per group</span>
            <small class="uef-hint">Only the groups you lead. The rate is the standard ensemble rate; the music director sets individual rates.</small>
            <div class="uef-grid">${groupRows || '<span class="uef-empty">Not in any of your groups</span>'}</div>
        </div>`;
}

/** Werte aus dem Formular lesen (Form für profile_save). */
export function readPaymentFields(root) {
    const profile = {};
    root.querySelectorAll('[data-pp]').forEach(i => { profile[i.dataset.pp] = i.type === 'checkbox' ? (i.checked ? 1 : 0) : i.value; });
    // Sätze je Code: alle Felder mitsenden, leer = Standardsatz (der Server löscht den persönlichen Satz)
    profile.Rates = {};
    root.querySelectorAll('[data-pp-rate]').forEach(i => { profile.Rates[i.dataset.ppRate] = i.value.trim(); });
    const groups = root.querySelectorAll('[data-pp-group]:not([disabled])');
    if (groups.length) { profile.GroupPay = {}; groups.forEach(s => { profile.GroupPay[s.dataset.ppGroup] = s.value; }); }
    return profile;
}

export async function savePaymentProfile(userId, profile, csrfToken = '') {
    const res = await fetch(API, {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
        body: JSON.stringify({ action: 'profile_save', userId: Number(userId), profile }),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok || d.success === false) throw new Error(d.error || `HTTP ${res.status}`);
    return d.profile;
}
