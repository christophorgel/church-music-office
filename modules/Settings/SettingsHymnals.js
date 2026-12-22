/**
 * /modules/Settings/SettingsHymnals.js
 * Settings → Library → Hymnals: Gesangbuecher mit Werkzahl und dem Schalter
 * „Report to OneLicense" (Hymnals.ReportOneLicense). Stuecke aus markierten Buechern
 * erscheinen im Uebersichts-PDF mit † und in der Fussnote „Report to OneLicense".
 * Seit 24.10.2026: eigene Hymnals anlegen (Name, Edition, Region), bearbeiten und — ohne Werke — löschen.
 * Rechte wie table-acl.php: anlegen ab Archiv-Editor, ändern/löschen nur Admin.
 */

import { dataService } from '/src/core/data-service.js';
import { escapeHtml } from '/src/core/utils.js';
import { notify } from '/src/core/notifications.js';
import { logger } from '/src/core/logger.js';
import { authService } from '/src/core/auth-service.js';
import { confirm } from '/src/core/confirmDialog.js';

const ICON_PLUS = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>';

let run = 0;

export async function initHymnals(panel) {
    const my = ++run;
    const canEdit = authService.isAdmin();
    const canCreate = canEdit || !!authService.canEditArchive?.();
    panel.innerHTML = `
        <div class="settings-page hyl-page">
            <header class="settings-page-head">
                <h2>Hymnals</h2>
                <p class="settings-page-desc">Pieces from a hymnal marked "Report to OneLicense" are flagged with † on the service overview PDF, with a footnote listing what has to be reported.</p>
            </header>
            ${canCreate ? `<div class="toolbar-card"><div class="toolbar-row"><div class="toolbar-group"></div>
                <div class="toolbar-group"><button type="button" class="btn btn-primary" data-action="add">${ICON_PLUS} Add hymnal</button></div>
            </div></div>` : ''}
            <div class="settings-table-wrap"><p style="padding:12px;color:#64748b;">Loading…</p></div>
        </div>`;
    let hymnals, works;
    try {
        [hymnals, works] = await Promise.all([dataService.load('Hymnals', true), dataService.load('Works')]);
    } catch (e) {
        logger.error('[SettingsHymnals] load failed', e);
        panel.querySelector('.settings-table-wrap').innerHTML = '<p style="padding:12px;color:#b91c1c;">Could not load hymnals.</p>';
        return;
    }
    if (my !== run) return;
    const counts = new Map();
    for (const w of works || []) {
        const h = String(w.HymnalsID ?? w.fields?.HymnalsID ?? '');
        if (h) counts.set(h, (counts.get(h) || 0) + 1);
    }
    const idOf = (h) => String(h.HymnalsID ?? h.id);
    let rows = [];
    let editId = null;   // Zeile im Bearbeiten-Modus, 'new' = neues Hymnal
    const sortRows = () => {
        rows = [...(hymnals || [])].sort((a, b) => (counts.get(idOf(b)) || 0) - (counts.get(idOf(a)) || 0)
            || String(a.Name || '').localeCompare(String(b.Name || '')));
    };

    const editRow = (h) => `
        <tr class="hyl-edit" data-edit="${h ? escapeHtml(idOf(h)) : 'new'}">
            <td><input type="text" class="field-input" data-f="Name" value="${escapeHtml(String(h?.Name || ''))}" placeholder="Hymnal name" maxlength="120" style="width:100%;">
                <input type="text" class="field-input" data-f="Region" value="${escapeHtml(String(h?.Region ?? 'US'))}" placeholder="Region" maxlength="20" style="width:90px;margin-top:6px;"></td>
            <td><input type="number" class="field-input" data-f="EditionYear" value="${escapeHtml(String(h?.EditionYear ?? ''))}" placeholder="Year" min="1500" max="2100" style="width:90px;"></td>
            <td style="text-align:right;">${h ? counts.get(idOf(h)) || 0 : 0}</td>
            <td style="text-align:center;white-space:nowrap;">
                <button type="button" class="btn btn-primary btn-sm" data-action="save">Save</button>
                <button type="button" class="btn btn-ghost btn-sm" data-action="cancel">Cancel</button>
            </td>
        </tr>`;

    const viewRow = (h) => {
        const n = counts.get(idOf(h)) || 0;
        return `
        <tr>
            <td><strong>${escapeHtml(String(h.Name || 'Untitled hymnal'))}</strong>${h.Region ? ` <span style="color:#94a3b8;">${escapeHtml(h.Region)}</span>` : ''}
                ${canEdit ? `<span style="float:right;white-space:nowrap;">
                    <button type="button" class="btn btn-ghost btn-sm" data-action="edit" data-id="${escapeHtml(idOf(h))}" title="Edit">✎</button>
                    ${n ? '' : `<button type="button" class="btn btn-ghost btn-sm" data-action="delete" data-id="${escapeHtml(idOf(h))}" title="Delete (no works assigned)">🗑</button>`}
                </span>` : ''}</td>
            <td>${escapeHtml(String(h.EditionYear ?? '—'))}</td>
            <td style="text-align:right;">${n}</td>
            <td style="text-align:center;"><input type="checkbox" data-hymnal="${escapeHtml(idOf(h))}"
                ${Number(h.ReportOneLicense) === 1 ? 'checked' : ''} ${canEdit ? '' : 'disabled'}
                title="Pieces from this hymnal must be reported to OneLicense" style="width:18px;height:18px;cursor:pointer;"></td>
        </tr>`;
    };

    const render = () => {
        sortRows();
        panel.querySelector('.settings-table-wrap').innerHTML = `
            <table class="data-table">
                <thead><tr><th>Hymnal</th><th style="width:110px;">Edition</th><th style="width:90px;text-align:right;">Works</th><th style="width:190px;text-align:center;">Report to OneLicense</th></tr></thead>
                <tbody>${editId === 'new' ? editRow(null) : ''}${rows.map(h => idOf(h) === editId ? editRow(h) : viewRow(h)).join('')}</tbody>
            </table>`;
        panel.querySelector('.hyl-edit [data-f="Name"]')?.focus();
    };
    render();

    async function save(tr) {
        const val = (f) => tr.querySelector(`[data-f="${f}"]`)?.value.trim() || '';
        const name = val('Name');
        if (!name) { notify.warning('Please enter a name.'); return; }
        const year = val('EditionYear');
        if (year && !/^\d{4}$/.test(year)) { notify.warning('Edition: a year like 2025.'); return; }
        const fields = { Name: name, EditionYear: year ? Number(year) : null, Region: val('Region') || null };
        const id = tr.dataset.edit;
        const dupe = rows.find(h => idOf(h) !== id && String(h.Name || '').trim().toLowerCase() === name.toLowerCase());
        if (dupe) { notify.warning(`"${name}" already exists.`); return; }
        tr.querySelectorAll('button').forEach(b => { b.disabled = true; });
        try {
            if (id === 'new') {
                const r = await dataService.create('Hymnals', { ...fields, ReportOneLicense: 0 });
                if (!r) throw new Error('create failed');
                notify.success(`Hymnal "${name}" added`);
            } else {
                if (!(await dataService.update('Hymnals', id, fields))) throw new Error('update failed');
                notify.success(`Hymnal "${name}" saved`);
            }
            editId = null;
            hymnals = await dataService.load('Hymnals', true);
            render();
        } catch (e) {
            logger.error('[SettingsHymnals] save failed', e);
            notify.error('Could not save');
            tr.querySelectorAll('button').forEach(b => { b.disabled = false; });
        }
    }

    async function remove(id) {
        const h = rows.find(x => idOf(x) === id);
        if (!h || counts.get(id)) return;
        const ok = await confirm({ message: `Delete the hymnal "${h.Name}"?`, details: 'No works are assigned to it.', danger: true });
        if (!ok) return;
        try {
            if (!(await dataService.delete('Hymnals', id))) throw new Error('delete failed');
            notify.success('Hymnal deleted');
            hymnals = await dataService.load('Hymnals', true);
            render();
        } catch (e) {
            logger.error('[SettingsHymnals] delete failed', e);
            notify.error('Could not delete');
        }
    }

    panel.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-action]');
        if (!btn || my !== run) return;
        const act = btn.dataset.action;
        if (act === 'add') { editId = 'new'; render(); }
        else if (act === 'edit') { editId = btn.dataset.id; render(); }
        else if (act === 'cancel') { editId = null; render(); }
        else if (act === 'save') save(btn.closest('tr'));
        else if (act === 'delete') remove(btn.dataset.id);
    });
    panel.addEventListener('keydown', (e) => {
        const tr = e.target.closest?.('.hyl-edit');
        if (!tr || my !== run) return;
        if (e.key === 'Enter') { e.preventDefault(); save(tr); }
        if (e.key === 'Escape') { editId = null; render(); }
    });

    panel.addEventListener('change', async (e) => {
        const cb = e.target.closest('input[data-hymnal]');
        if (!cb || my !== run) return;
        const id = cb.dataset.hymnal;
        const fields = { ReportOneLicense: cb.checked ? 1 : 0 };
        cb.disabled = true;
        try {
            const res = await fetch(`/api/db-proxy.php?table=Hymnals&id=${encodeURIComponent(id)}`, {
                method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fields })
            });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            dataService.updateLocalRecord('Hymnals', id, fields);
            const name = rows.find(h => idOf(h) === id)?.Name || 'Hymnal';
            notify.success(cb.checked ? `${name}: report to OneLicense` : `${name}: no OneLicense report`);
        } catch (e2) {
            logger.error('[SettingsHymnals] save failed', e2);
            cb.checked = !cb.checked;
            notify.error('Could not save');
        } finally {
            cb.disabled = !canEdit;
        }
    });
}
