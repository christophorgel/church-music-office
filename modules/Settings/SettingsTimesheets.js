/**
 * /modules/Settings/SettingsTimesheets.js
 * Settings → Organization → Payroll & Timesheets (api/timesheets.php, action=settings / settings_save / codes_save).
 *
 * Freischalten für Mitarbeiter, Rhythmus der Abrechnungszeiträume, Frist, Buchhaltungs-Adresse,
 * automatische E-Mails (alle standardmäßig AUS), Event-Codes mit Sätzen, Standard-Code je Rolle,
 * Standardzeiten je Art des Einsatzes, Konten für Check Requests. Wer welchen Zahlungsweg hat,
 * steht im Modul Timesheets → „People & payment".
 */

import { escapeHtml } from '/src/core/utils.js';
import { notify } from '/src/core/notifications.js';
import { logger } from '/src/core/logger.js';
import { authService } from '/src/core/auth-service.js';

const API = '/api/timesheets.php';
const esc = (v) => escapeHtml(v == null ? '' : String(v));
const KINDS = { service: 'Masses and services', rehearsal: 'Rehearsals', funeral: 'Funerals', wedding: 'Weddings' };
/** Rollen mit eigenem Konto — gehen vor der Kategorie (leer = Konto der Kategorie). */
const AP_ROLE_KINDS = { section_leader: 'Section Leader (service)', section_leader_rehearsal: 'Section Leader (rehearsal)',
    cantor: 'Cantor (Mass)', organist: 'Organist (Mass)', organist_rehearsal: 'Organist (rehearsal)' };
const NOTIFY = {
    ready:     ['Timesheet ready', 'Email employees when their timesheet for a new pay period was filled in from the schedule.'],
    reminder:  ['Reminder before the deadline', 'Email employees the day before the deadline if they have not signed yet.'],
    submitted: ['Timesheet submitted', 'Email you when an employee signs and submits a timesheet.'],
    decided:   ['Approved or returned', 'Email employees when you approve or return their timesheet.'],
};

let run = 0;

async function call(action, body) {
    const res = body === undefined
        ? await fetch(`${API}?action=${action}`, { credentials: 'same-origin' })
        : await fetch(API, {
            method: 'POST', credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': authService.getCsrfToken() || '' },
            body: JSON.stringify({ action, ...body }),
        });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.success === false) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
}

/** Anzeige eines Codes: „207920 — Section Leader“, ohne Nummer nur die Bezeichnung (Lohnart noch nicht vergeben). */
const codeText = (c) => (c ? (c.PayrollCode ? `${c.PayrollCode} — ${c.Label}` : c.Label) : '');

export async function initTimesheets(panel) {
    const my = ++run;
    panel.innerHTML = `
        <div class="settings-page tss-page">
            <header class="settings-page-head">
                <h2>Payroll &amp; Timesheets</h2>
                <p class="settings-page-desc">Pay periods, event codes and rates, and who sees the timesheets. Who is paid how (timesheet or check request) is set per person in <strong>Timesheets → People &amp; payment</strong>.</p>
            </header>
            <p class="tss-loading">Loading…</p>
        </div>`;
    let data;
    try { data = await call('settings'); }
    catch (e) {
        logger.error('[SettingsTimesheets] load', e);
        panel.querySelector('.tss-loading').textContent = 'Could not load: ' + e.message;
        return;
    }
    if (my !== run) return;
    render(panel, data);
}

/** Konto-Auswahl aus dem Kontenplan (Budget → BudgetAccounts); ein alter Wert außerhalb bleibt sichtbar. */
function acctSelect(value, accounts) {
    const v = String(value || '');
    const known = accounts.some(a => String(a.Code) === v);
    return `<select class="field-select" data-a>
        <option value="">—</option>
        ${!known && v ? `<option value="${esc(v)}" selected>${esc(v)} (not in the chart of accounts)</option>` : ''}
        ${accounts.map(a => `<option value="${esc(a.Code)}" ${String(a.Code) === v ? 'selected' : ''}>${esc(a.Code)} · ${esc(a.Name)}</option>`).join('')}
    </select>`;
}

let codePeople = [];   // Personen mit Zahlungsweg (Settings-Antwort) für „Only for“ in der Code-Tabelle
let codeAccounts = [];   // Kontenplan für „Acct #“ je Lohnart (Check Requests)

function render(panel, { config: c, codes, roles, choirs = [], budgetKeys = {}, budgetSubs = [], accounts = [], people = [] }) {
    codePeople = people;
    codeAccounts = accounts;
    const page = panel.querySelector('.tss-page');
    page.querySelector('.tss-loading')?.remove();
    page.querySelectorAll('.settings-card').forEach(el => el.remove());

    const codeSelect = (name, value) => `<select class="field-select" data-${name}>
        ${codes.filter(x => Number(x.Active) || x.Code === value).map(x => `<option value="${esc(x.Code)}" ${x.Code === value ? 'selected' : ''}>${esc(codeText(x))}</option>`).join('')}
    </select>`;

    page.insertAdjacentHTML('beforeend', `
        <section class="settings-card">
            <div class="settings-card-head"><h3>Pay periods</h3></div>
            <div class="tss-grid">
                <label class="tss-field"><span>Rhythm</span>
                    <select class="field-select" data-cfg="mode">
                        <option value="biweekly" ${c.mode === 'biweekly' ? 'selected' : ''}>Every 2 weeks (Sunday – Saturday)</option>
                        <option value="semimonthly" ${c.mode === 'semimonthly' ? 'selected' : ''}>Twice a month (1st–15th, 16th–end)</option>
                    </select></label>
                <label class="tss-field" data-anchor-field ${c.mode === 'biweekly' ? '' : 'hidden'}><span>First day of a pay period</span>
                    <input type="date" class="field-input" data-cfg="anchor" value="${esc(c.anchor)}"></label>
                <div class="tss-field"><span>Timesheets due</span>
                    <div style="display:flex;gap:6px;align-items:center;">
                        <input type="number" min="0" max="13" class="field-input" data-cfg="deadlineDays" value="${esc(Math.abs(c.deadlineDays))}" style="width:70px;flex:none;" aria-label="Days">
                        <select class="field-select" data-cfg="deadlineDir" aria-label="Before or after the period ends">
                            <option value="before" ${c.deadlineDays >= 0 ? 'selected' : ''}>days before the period ends</option>
                            <option value="after" ${c.deadlineDays < 0 ? 'selected' : ''}>days after the period ends</option>
                        </select>
                    </div></div>
                <label class="tss-field"><span>Due time (employees)</span>
                    <input type="time" class="field-input" data-cfg="deadlineTime" value="${esc(c.deadlineTime || '')}"></label>
                <div class="tss-field"><span>Payroll deadline (you → payroll)</span>
                    <div style="display:flex;gap:6px;align-items:center;">
                        <input type="number" min="0" max="13" class="field-input" data-cfg="payrollDays" value="${esc(c.payrollDays ?? 2)}" style="width:70px;flex:none;" aria-label="Days after the period ends">
                        <span style="font-weight:400;white-space:nowrap;">days after, at</span>
                        <input type="time" class="field-input" data-cfg="payrollTime" value="${esc(c.payrollTime || '')}" aria-label="Payroll deadline time">
                    </div></div>
                <div class="tss-field"><span>Payday</span>
                    <div style="display:flex;gap:6px;align-items:center;">
                        <input type="number" min="0" max="21" class="field-input" data-cfg="paydayDays" value="${esc(c.paydayDays ?? 6)}" style="width:70px;flex:none;" aria-label="Days after the period ends">
                        <span style="font-weight:400;white-space:nowrap;">days after the period ends</span>
                    </div></div>
                <label class="tss-field"><span>Accounting email (for “Send to accounting”)</span>
                    <input type="text" class="field-input" data-cfg="accountingEmail" value="${esc(c.accountingEmail)}" placeholder="accounting@example.org"></label>
            </div>
            <p class="tss-hint">Changes apply to pay periods that do not exist yet. Periods already opened keep their dates.</p>
        </section>

        <section class="settings-card">
            <div class="settings-card-head"><h3>Test mode</h3></div>
            <label class="tss-field"><span>Send all timesheet emails only to</span>
                <input type="email" class="field-input" data-cfg="testEmail" value="${esc(c.testEmail || '')}" placeholder="empty = test mode off"></label>
            <p class="tss-hint">While an address is set here, every email from Timesheets (“Send to accounting” and all notifications) goes only to this address, marked [TEST] with the real recipients in the text. Push notifications are not sent. Clear the field to go live.</p>
        </section>

        <section class="settings-card">
            <div class="settings-card-head"><h3>Automatic emails</h3></div>
            <p class="tss-hint">All off by default. Nothing is sent automatically until you switch it on here. Push notifications follow the same switches.</p>
            ${Object.entries(NOTIFY).map(([k, [t, d]]) => `
                <label class="tss-switch"><input type="checkbox" data-notify="${k}" ${c.notify[k] ? 'checked' : ''}>
                    <span><strong>${esc(t)}</strong><br><span class="tss-hint">${esc(d)}</span></span></label>`).join('')}
        </section>

        <section class="settings-card">
            <div class="settings-card-head"><h3>Which rate pays what</h3></div>
            <p class="tss-hint">Fixed since Nov 4, 2026. The amount is each person's own rate from the Employee Database (or the Payment tab). People without a rate there get the fee entered at the service.</p>
            <ul class="tss-hint">
                <li><strong>Musician</strong> — cantor, organist, organist rehearsal, paid ensemble members (e.g. Sunday Night Ensemble), choir director/accompanist/assistant, extra musicians at Masses</li>
                <li><strong>Section Leader</strong> — services and rehearsals (also as a substitute for a section leader), and paid singers in the section-leader choirs below</li>
                <li><strong>Funeral / Wedding / Quinceañera</strong> — cantor, organist and extra musicians</li>
                <li><strong>Event coordination</strong> — the person chosen as coordinator in Services (concerts)</li>
                <li><strong>Admin</strong> and <strong>Children Choir / Voice Lessons</strong> — hourly; Children Choir also for directing the Children's Choir</li>
            </ul>
        </section>

        <section class="settings-card">
            <div class="settings-card-head"><h3>Section leaders</h3></div>
            <p class="tss-hint">Section leaders are paid for rehearsals and services of these choirs (and for services without a choir). Leave all unchecked to count every choir. Choir directors are set per person in Timesheets → People &amp; payment.</p>
            <div class="tss-choirs">${choirs.map(ch => `<label class="checkbox-inline"><input type="checkbox" data-slchoir="${ch.id}" ${(c.slChoirs || []).includes(String(ch.id)) ? 'checked' : ''}> ${esc(ch.Name)}</label>`).join('')}</div>
        </section>

        <section class="settings-card">
            <div class="settings-card-head"><h3>Standard times</h3></div>
            <p class="tss-hint">Start and end suggested on the timesheet. Rehearsals run from their start to their end time (set per choir under Choirs → Edit → Length, changeable per rehearsal under Services); the minutes here are added before the start and after the end. Other events: minutes before and after the start. Employees correct them if needed.</p>
            <table class="data-table tss-table">
                <thead><tr><th>Kind of event</th><th>Minutes before</th><th>Minutes after</th><th>Example</th></tr></thead>
                <tbody>${Object.entries(KINDS).map(([k, label]) => `<tr data-time="${k}">
                    <td>${esc(label)}</td>
                    <td><input type="number" min="0" max="240" class="field-input" data-before value="${esc(c.standardTimes[k]?.before ?? 0)}"></td>
                    <td><input type="number" min="0" max="720" class="field-input" data-after value="${esc(c.standardTimes[k]?.after ?? 60)}"></td>
                    <td class="tss-example"></td></tr>`).join('')}</tbody>
            </table>
        </section>

        <section class="settings-card">
            <div class="settings-card-head"><h3>Budget</h3></div>
            <p class="tss-hint">When you approve a timesheet or check request, its amounts are booked into the budget (Budget → items). Undo approval or returning the timesheet removes them again.</p>
            <div class="tss-grid">
                ${Object.entries(budgetKeys).map(([k, label]) => `<label class="tss-field"><span>${esc(label)}</span>
                    <select class="field-select" data-budget="${esc(k)}">
                        <option value="" ${c.budgetMap?.[k] === '' ? 'selected' : ''}>— not booked —</option>
                        ${k === 'choir' ? `<option value="@choir" ${c.budgetMap?.[k] === '@choir' ? 'selected' : ''}>Category named like the choir</option>` : ''}
                        ${k === 'other' ? `<option value="@person" ${c.budgetMap?.[k] === '@person' ? 'selected' : ''}>By the person's role (Section Leaders / Cantors / Organists)</option>` : ''}
                        ${budgetSubs.map(sc => `<option value="${sc.id}" ${String(c.budgetMap?.[k]) === String(sc.id) ? 'selected' : ''}>${esc(sc.cat ? `${sc.cat} → ${sc.name}` : sc.name)}</option>`).join('')}
                    </select></label>`).join('')}
            </div>
        </section>

        <section class="settings-card">
            <div class="settings-card-head"><h3>Check requests</h3></div>
            <p class="tss-hint">Account (from the chart of accounts, Settings → Chart of Accounts) and class code filled into the “Office use only” part of check requests. Order: a group's account (Choirs → Edit), then the payroll code's account (table below), then the role, then the kind of event.</p>
            <table class="data-table tss-table">
                <thead><tr><th>Kind of event</th><th>Acct #</th><th>Class code</th></tr></thead>
                <tbody>${Object.entries({ ...KINDS, ...AP_ROLE_KINDS }).map(([k, label]) => `<tr data-acct="${k}"${AP_ROLE_KINDS[k] ? ' class="tss-role-row"' : ''}>
                    <td>${esc(label)}</td>
                    <td>${acctSelect(c.apAccounts[k]?.acct, accounts)}</td>
                    <td><input type="text" class="field-input" data-c value="${esc(c.apAccounts[k]?.cls || '')}" placeholder="e.g. Wedding"></td></tr>`).join('')}</tbody>
            </table>
        </section>

        <div class="tss-save"><button type="button" class="btn btn-primary" data-act="save">Save settings</button></div>

        <section class="settings-card">
            <div class="settings-card-head"><h3>Payroll codes</h3></div>
            <p class="tss-hint">The parish's payroll codes (e.g. 207921 Wedding, 207920 Section Leader, 207919 Admin Hours Office). Leave the number empty until the parish assigns one; the code is still usable and prints as “pending”. Each person has their own fixed rate per code (Timesheets → People &amp; payment → Payment); the standard rate here only applies to people without one. Acct # and class code go into the “Office use only” part of check requests (before the role and the kind of event below). Codes that are no longer used are switched off (untick “In use”); they stay on old timesheets and are hidden here.</p>
            <table class="data-table tss-table tss-codes">
                <thead><tr><th>Code #</th><th>Description</th><th>Standard rate ($)</th><th>Per</th><th>Acct #</th><th>Class code</th><th>Only for</th><th>In use</th></tr></thead>
                <tbody>${codes.filter(x => Number(x.Active)).map(x => codeRow(x)).join('')}${codes.filter(x => !Number(x.Active)).map(x => codeRow(x).replace('<tr data-code-row>', '<tr data-code-row data-off hidden>')).join('')}</tbody>
            </table>
            <div class="tss-row-actions">
                ${codes.some(x => !Number(x.Active)) ? `<button type="button" class="btn btn-ghost btn-sm" data-act="toggle-off">Show switched-off codes (${codes.filter(x => !Number(x.Active)).length})</button>` : ''}
                <button type="button" class="btn btn-secondary btn-sm" data-act="add-code">+ Add code</button>
                <button type="button" class="btn btn-primary" data-act="save-codes">Save codes</button>
            </div>
        </section>`);

    const updateExamples = () => page.querySelectorAll('tr[data-time]').forEach(tr => {
        const b = +tr.querySelector('[data-before]').value || 0, a = +tr.querySelector('[data-after]').value || 0;
        const fmt = (m) => { m = ((m % 1440) + 1440) % 1440; const h = Math.floor(m / 60); return `${(h % 12) || 12}:${String(m % 60).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`; };
        tr.querySelector('.tss-example').textContent = tr.dataset.time === 'rehearsal'
            ? `rehearsal 7:15–8:45 PM → ${fmt(1155 - b)} – ${fmt(1245 + a)}`
            : `10:15 AM → ${fmt(615 - b)} – ${fmt(615 + a)}`;
    });
    updateExamples();
    page.addEventListener('input', (e) => { if (e.target.closest('tr[data-time]')) updateExamples(); });
    page.querySelector('[data-cfg="mode"]').addEventListener('change', (e) => {
        page.querySelector('[data-anchor-field]').hidden = e.target.value !== 'biweekly';
    });

    page.onclick = async (e) => {
        const act = e.target.closest('[data-act]')?.dataset.act;
        if (act === 'add-code') {
            page.querySelector('.tss-codes tbody').insertAdjacentHTML('beforeend', codeRow({ Code: '', PayrollCode: '', Label: '', Rate: '', RateType: 'event', Acct: '', ClassCode: '', Active: 1 }, true));
            page.querySelector('.tss-codes tbody tr:last-child [data-k="PayrollCode"]').focus();
        }
        if (act === 'toggle-off') {
            const rows = [...page.querySelectorAll('tr[data-off]')];
            const show = rows.some(r => r.hidden);
            rows.forEach(r => { r.hidden = !show; });
            e.target.textContent = show ? 'Hide switched-off codes' : `Show switched-off codes (${rows.length})`;
        }
        if (act === 'save') await saveSettings(page, e.target);
        if (act === 'save-codes') await saveCodes(page, e.target, panel);
    };
}

function codeRow(x, isNew = false) {
    // Interner Schlüssel (x.Code) bleibt verborgen und stabil; sichtbar ist die Lohnart-Nummer der Gemeinde
    return `<tr data-code-row>
        <td><input type="hidden" data-k="Code" value="${esc(x.Code)}"><input type="text" class="field-input tss-code" data-k="PayrollCode" value="${esc(x.PayrollCode ?? '')}" maxlength="20" placeholder="pending" title="${isNew ? 'Payroll code of the parish (leave empty until assigned)' : `Internal key: ${esc(x.Code)}`}"></td>
        <td><input type="text" class="field-input" data-k="Label" value="${esc(x.Label)}"></td>
        <td><input type="number" step="0.01" min="0" class="field-input tss-rate" data-k="Rate" value="${esc(x.Rate ?? '')}"></td>
        <td><select class="field-select" data-k="RateType"><option value="event" ${x.RateType !== 'hour' ? 'selected' : ''}>event</option><option value="hour" ${x.RateType === 'hour' ? 'selected' : ''}>hour</option></select></td>
        <td>${acctSelect(x.Acct, codeAccounts).replace('data-a', 'data-k="Acct"')}</td>
        <td><input type="text" class="field-input tss-cls" data-k="ClassCode" value="${esc(x.ClassCode ?? '')}" placeholder="Wedding"></td>
        <td><select class="field-select" data-k="BenutzerID"><option value="">everyone</option>${codePeople.map(p =>
            `<option value="${esc(p.id)}" ${String(x.BenutzerID || '') === String(p.id) ? 'selected' : ''}>${esc(p.Vorname)} ${esc(p.Nachname)}</option>`).join('')}</select></td>
        <td><input type="checkbox" data-k="Active" ${Number(x.Active) ? 'checked' : ''}></td>
    </tr>`;
}

async function saveSettings(page, btn) {
    const val = (k) => page.querySelector(`[data-cfg="${k}"]`);
    const config = {
        mode: val('mode').value,
        anchor: val('anchor').value,
        // Frist relativ zum Periodenende: negativ = danach (OLQA: 2 Tage danach = Montag)
        deadlineDays: (val('deadlineDir').value === 'after' ? -1 : 1) * Math.abs(+val('deadlineDays').value || 0),
        deadlineTime: val('deadlineTime').value,
        payrollDays: +val('payrollDays').value || 0,
        payrollTime: val('payrollTime').value,
        paydayDays: +val('paydayDays').value || 0,
        accountingEmail: val('accountingEmail').value,
        testEmail: val('testEmail').value,
        slChoirs: [...page.querySelectorAll('[data-slchoir]:checked')].map(i => i.dataset.slchoir),
        budgetMap: Object.fromEntries([...page.querySelectorAll('[data-budget]')].map(s => [s.dataset.budget, s.value])),
        notify: Object.fromEntries([...page.querySelectorAll('[data-notify]')].map(i => [i.dataset.notify, i.checked])),
        standardTimes: Object.fromEntries([...page.querySelectorAll('tr[data-time]')].map(tr => [tr.dataset.time,
            { before: +tr.querySelector('[data-before]').value || 0, after: +tr.querySelector('[data-after]').value || 0 }])),
        apAccounts: Object.fromEntries([...page.querySelectorAll('tr[data-acct]')].map(tr => [tr.dataset.acct,
            { acct: tr.querySelector('[data-a]').value, cls: tr.querySelector('[data-c]').value }])),
    };
    btn.disabled = true;
    try {
        await call('settings_save', { config });
        notify.success('Settings saved.');
    } catch (e) { notify.error(e.message); }
    finally { btn.disabled = false; }
}

async function saveCodes(page, btn, panel) {
    const codes = [...page.querySelectorAll('[data-code-row]')].map(tr => ({
        Code: tr.querySelector('[data-k="Code"]').value.trim(),
        PayrollCode: tr.querySelector('[data-k="PayrollCode"]').value.trim(),
        Label: tr.querySelector('[data-k="Label"]').value.trim(),
        Rate: tr.querySelector('[data-k="Rate"]').value,
        RateType: tr.querySelector('[data-k="RateType"]').value,
        Acct: tr.querySelector('[data-k="Acct"]').value,
        ClassCode: tr.querySelector('[data-k="ClassCode"]').value.trim(),
        BenutzerID: tr.querySelector('[data-k="BenutzerID"]').value || null,
        Active: tr.querySelector('[data-k="Active"]').checked,
    })).filter(x => x.Code || x.Label || x.PayrollCode);
    btn.disabled = true;
    try {
        await call('codes_save', { codes });
        notify.success('Codes saved.');
        render(panel, await call('settings'));
    } catch (e) { notify.error(e.message); }
    finally { btn.disabled = false; }
}
