/**
 * /modules/Settings/SettingsAccounts.js
 * Settings → Organization → Chart of Accounts (seit 30.09.2026): der Kontenplan der Pfarrei (BudgetAccounts).
 * Budget-Unterkategorien (Budget → Edit Subcategory), Timesheets-Konten und Chor-Konten wählen nur noch
 * aus dieser Liste — Kontonummern werden nirgends mehr frei eingetippt.
 * Löschen geht nur, solange kein Budget-Posten das Konto nutzt; sonst deaktivieren (bleibt an alten Posten).
 */

import { dataService } from '/src/core/data-service.js';
import { escapeHtml } from '/src/core/utils.js';
import { notify } from '/src/core/notifications.js';
import { logger } from '/src/core/logger.js';
import { confirm } from '/src/core/confirmDialog.js';
import { apiJson, insertedId } from '/modules/Budget/budget-shared.js';

let run = 0;
const flat = (r) => (r?.fields ? { id: r.id, ...r.fields } : r);
const byCode = (a, b) => String(a.Code).localeCompare(String(b.Code), undefined, { numeric: true });

export async function initAccounts(panel) {
    const my = ++run;
    panel.innerHTML = `
        <div class="settings-page acc-page">
            <header class="settings-page-head">
                <h2>Chart of Accounts</h2>
                <p class="settings-page-desc">The parish account numbers (from Finance). Budget subcategories, payroll and choir payments pick their account from this list — numbers are not typed in anywhere else.</p>
            </header>
            <div class="settings-table-wrap"><p style="padding:12px;color:#64748b;">Loading…</p></div>
        </div>`;
    ['BudgetAccounts', 'BudgetLines'].forEach(t => {
        if (dataService.shareLinks && !dataService.shareLinks[t]) dataService.shareLinks[t] = `/api/db-proxy.php?table=${t}`;
    });
    let accounts, lines, choirs, tsAcct = [];
    try {
        [accounts, lines, choirs] = await Promise.all([dataService.load('BudgetAccounts', true), dataService.load('BudgetLines', true), dataService.load('Choirs').catch(() => [])]);
        // Konten aus Payroll & Timesheets (je Einsatzart/Rolle)
        const ts = await apiJson('/api/timesheets.php?action=settings').catch(() => null);
        tsAcct = Object.entries(ts?.config?.apAccounts || {}).map(([k, v]) => [String(v?.acct || '').trim(), k]).filter(([c]) => c);
    } catch (e) {
        logger.error('[SettingsAccounts] load failed', e);
        panel.querySelector('.settings-table-wrap').innerHTML = '<p style="padding:12px;color:#b91c1c;">Could not load the chart of accounts.</p>';
        return;
    }
    if (my !== run) return;
    const state = {
        accounts: (accounts || []).map(flat), lines: (lines || []).map(flat).filter(l => Number(l.Active ?? 1) !== 0),
        // Code → weitere Nutzer (Timesheets-Einstellungen, Chöre)
        otherUse: new Map(),
    };
    const addUse = (code, label) => { if (!code) return; if (!state.otherUse.has(code)) state.otherUse.set(code, []); state.otherUse.get(code).push(label); };
    tsAcct.forEach(([code, k]) => addUse(code, `Payroll: ${k.replace(/_/g, ' ')}`));
    (choirs || []).map(flat).forEach(c => addUse(String(c.PayAcct || '').trim(), `Choir: ${c.Name}`));
    render(panel, state);
}

function render(panel, state) {
    const used = (id) => state.lines.filter(l => String(l.AccountID) === String(id));
    const rows = [...state.accounts].sort(byCode).map(a => {
        if (Number(a.IsGroup)) {
            return `<tr class="acc-group"><td><strong>${escapeHtml(a.Code)}</strong></td><td colspan="5"><strong>${escapeHtml(a.Name || '')}</strong></td></tr>`;
        }
        const u = [...used(a.id).map(l => l.Name), ...(state.otherUse.get(String(a.Code)) || [])];
        const inactive = Number(a.Active ?? 1) === 0;
        return `
            <tr data-acc="${escapeHtml(String(a.id))}" class="${inactive ? 'acc-inactive' : ''}">
                <td style="white-space:nowrap;font-variant-numeric:tabular-nums;"><strong>${escapeHtml(a.Code)}</strong></td>
                <td><input type="text" class="field-input" data-f="Name" value="${escapeHtml(a.Name || '')}" maxlength="150" style="height:34px;padding:0 10px;"></td>
                <td>${a.Type === 'income' ? 'Income' : 'Expense'}</td>
                <td title="${escapeHtml(u.join(', '))}" style="text-align:right;">${u.length || '–'}</td>
                <td style="text-align:center;"><input type="checkbox" data-f="Active" ${inactive ? '' : 'checked'} title="Active (can be chosen)" style="width:18px;height:18px;cursor:pointer;"></td>
                <td style="text-align:center;">${u.length ? '' : `<button type="button" class="btn btn-ghost btn-sm" data-del title="Delete account">✕</button>`}</td>
            </tr>`;
    }).join('');

    panel.querySelector('.settings-table-wrap').innerHTML = `
        <table class="data-table">
            <thead><tr><th style="width:110px;">Account</th><th>Name</th><th style="width:90px;">Type</th><th style="width:110px;text-align:right;">Used by</th><th style="width:80px;text-align:center;">Active</th><th style="width:60px;"></th></tr></thead>
            <tbody>${rows}</tbody>
        </table>
        <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:12px;padding:12px;border:1px dashed var(--color-border);border-radius:8px;">
            <input type="text" class="field-input" id="accNewCode" placeholder="Number, e.g. 6408.07" maxlength="20" style="flex:0 0 170px;">
            <input type="text" class="field-input" id="accNewName" placeholder="Name" maxlength="150" style="flex:1 1 240px;">
            <select class="field-select" id="accNewType" style="flex:0 0 130px;"><option value="expense">Expense</option><option value="income">Income</option></select>
            <button type="button" class="btn btn-primary" id="accAdd">+ Add account</button>
        </div>
        <p style="margin:10px 2px 0;font-size:0.8rem;color:#64748b;">“Used by” = budget subcategories, payroll settings and choirs on this account (hover for details). An account in use cannot be deleted — switch it off instead.</p>`;

    const wrap = panel.querySelector('.settings-table-wrap');
    wrap.onchange = async (e) => {
        const row = e.target.closest('[data-acc]');
        const f = e.target.dataset.f;
        if (!row || !f) return;
        const id = row.dataset.acc;
        const value = f === 'Active' ? (e.target.checked ? 1 : 0) : e.target.value.trim();
        if (f === 'Name' && !value) { notify.warning('The name cannot be empty'); render(panel, state); return; }
        try {
            await apiJson(`/api/db-proxy.php?table=BudgetAccounts&id=${encodeURIComponent(id)}`, { method: 'PUT', body: { fields: { [f]: value } } });
            Object.assign(state.accounts.find(a => String(a.id) === id) || {}, { [f]: value });
            if (f === 'Active') render(panel, state);
            notify.success('Saved');
        } catch (err) {
            logger.error('[SettingsAccounts] save', err);
            notify.error('Could not save: ' + err.message);
            render(panel, state);
        }
    };
    wrap.onclick = async (e) => {
        if (e.target.closest('[data-del]')) {
            const id = e.target.closest('[data-acc]').dataset.acc;
            const a = state.accounts.find(x => String(x.id) === id);
            if (!(await confirm({ title: 'Delete account', message: `Delete account ${a?.Code} “${a?.Name}”?`, danger: true, confirmText: 'Delete' }))) return;
            try {
                await apiJson(`/api/db-proxy.php?table=BudgetAccounts&id=${encodeURIComponent(id)}`, { method: 'DELETE' });
                state.accounts = state.accounts.filter(x => String(x.id) !== id);
                render(panel, state);
                notify.success(`Account ${a?.Code} deleted`);
            } catch (err) { notify.error('Could not delete: ' + err.message); }
            return;
        }
        if (e.target.closest('#accAdd')) {
            const Code = panel.querySelector('#accNewCode').value.trim();
            const Name = panel.querySelector('#accNewName').value.trim();
            if (!Code || !Name) { notify.warning('Please enter number and name'); return; }
            if (state.accounts.some(a => String(a.Code) === Code)) { notify.warning(`Account ${Code} already exists`); return; }
            const fields = { Code, Name, Type: panel.querySelector('#accNewType').value, IsGroup: 0, Active: 1 };
            try {
                const id = insertedId(await apiJson('/api/db-proxy.php?table=BudgetAccounts', { method: 'POST', body: { fields } }));
                state.accounts.push({ id, ...fields });
                render(panel, state);
                notify.success(`Account ${Code} added`);
            } catch (err) { notify.error('Could not add: ' + err.message); }
        }
    };
}
