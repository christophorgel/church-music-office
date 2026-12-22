/**
 * /modules/Settings/SettingsModalBuilder.js
 * Settings → Advanced → Modal Builder
 *
 * Liste aller Modal-Layouts (layouts/*.json) mit Suche, Anlegen, Duplizieren, Löschen.
 * „Edit" öffnet den Vollbild-Builder (ModalBuilder/ModalBuilder.js).
 *
 * Schutz vor Überschreiben: neue Layouts und Duplikate werden mit `create: true` gesendet —
 * der Server antwortet mit 409 LAYOUT_EXISTS statt ein bestehendes Layout zu ersetzen.
 * Bei jedem Speichern legt der Server die vorige Version in layouts/_history/ ab (letzte 20).
 *
 * Löschschutz: Layouts, auf die ServiceTypes.Modal / Category.Modal zeigen oder die im Code
 * als Standard-Layout verdrahtet sind (ModalLayoutRenderer), sind nicht löschbar.
 */

import { notify } from '/src/core/notifications.js';
import { authService } from '/src/core/auth-service.js';
import { confirm } from '/src/core/confirmDialog.js';
import { invalidateLayoutCache } from '/src/core/ModalLayoutRenderer.js';
import { showModal } from './Settings.js';
import { logger } from '/src/core/logger.js';
import { dataService } from '/src/core/data-service.js';
import { escapeHtml } from '/src/core/utils.js';
import { formatInstantUs } from '/src/core/parish-time.js';
import { listLayouts, fetchLayout, saveLayout, deleteLayout, toLayoutName } from './ModalBuilder/layoutApi.js';

// Im Code fest verdrahtete Layout-Namen (Stand 13.09.2026, ModalLayoutRenderer.js):
// getLayoutNameForType FALLBACK, openWorkDetailById fallback, Psalm/Alleluia-Bearbeiten.
const BUILT_IN_LAYOUTS = new Set([
    'mass', 'choir', 'funeral', 'wedding', 'concert', 'schoolservice',
    'archive-choir', 'archive-ensemble', 'archive-organ', 'archive-orchestra', 'archive-hymn', 'archive-psalm',
    'archive-liturgy', 'archive-instruments', 'archive-alleluia', 'archive-organ-plus'
]);

const ICON_EDIT = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>';
const ICON_COPY = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
const ICON_DELETE = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>';
const ICON_PLUS = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>';

const DEFAULT_GRADIENT = '#1e3a5f, #2d5a87';
const DEFAULT_ACCENT = '#2196F3';

// ============================================================
// STATE
// ============================================================
const state = {
    run: 0,
    layouts: [],
    loadError: '',
    query: '',
    serviceTypes: [],
    categories: [],
};
let panel = null;

// ============================================================
// INIT
// ============================================================

export async function initModalBuilder(panelEl) {
    panel = panelEl;
    const run = ++state.run;

    panel.innerHTML = renderShell();
    bindShell();

    await Promise.all([loadMasterData(), loadLayouts()]);
    if (run !== state.run || !panel?.isConnected) return;
    renderRows();
}

async function loadMasterData() {
    try {
        const [types, cats] = await Promise.all([
            dataService.load('ServiceTypes'),
            dataService.load('Category')
        ]);
        state.serviceTypes = types || [];
        state.categories = cats || [];
    } catch (e) {
        logger.error('[SettingsModalBuilder] Failed to load master data:', e);
    }
}

async function loadLayouts() {
    try {
        state.layouts = await listLayouts();
        state.loadError = '';
    } catch (e) {
        logger.error('[SettingsModalBuilder] Failed to load layouts:', e);
        state.layouts = [];
        state.loadError = e.message;
    }
}

async function reload() {
    const run = state.run;
    await loadLayouts();
    if (run !== state.run || !panel?.isConnected) return;
    renderRows();
}

// ============================================================
// RENDER
// ============================================================

function renderShell() {
    const isAdmin = authService.isAdmin();
    return `
        <div class="settings-page mbl-page">
            <header class="settings-page-head">
                <h2>Modal Builder</h2>
                <p class="settings-page-desc">Layouts of the service and archive detail dialogs. Every save keeps the previous version on the server.</p>
            </header>

            <div class="toolbar-card">
                <div class="toolbar-row">
                    <div class="toolbar-group">
                        <div class="field-group">
                            <label for="mblSearch">Search</label>
                            <input type="search" id="mblSearch" class="field-input mbl-search" placeholder="Name or title" value="${escapeHtml(state.query)}" autocomplete="off">
                        </div>
                    </div>
                    ${isAdmin ? `
                        <div class="toolbar-group">
                            <button type="button" class="btn btn-primary" id="mblAdd">${ICON_PLUS}<span>New layout</span></button>
                        </div>` : ''}
                </div>
            </div>

            <div class="settings-table-wrap">
                <table class="data-table mbl-table">
                    <thead>
                        <tr>
                            <th>Name</th>
                            <th>Title</th>
                            <th>Mode</th>
                            <th>Used by</th>
                            <th class="mbl-col-num">Fields</th>
                            <th>Modified</th>
                            ${isAdmin ? '<th class="mbl-col-actions"><span class="mbl-sr">Actions</span></th>' : ''}
                        </tr>
                    </thead>
                    <tbody id="mblBody">
                        <tr><td colspan="${isAdmin ? 7 : 6}" class="settings-empty">Loading layouts…</td></tr>
                    </tbody>
                </table>
            </div>
        </div>
    `;
}

function bindShell() {
    const search = panel.querySelector('#mblSearch');
    search?.addEventListener('input', () => {
        state.query = search.value;
        renderRows();
    });
    panel.querySelector('#mblAdd')?.addEventListener('click', handleAddLayout);

    // Ein Delegations-Listener für alle Zeilen-Aktionen (Panel-Inhalt wird bei init neu gebaut)
    panel.querySelector('#mblBody')?.addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-action]');
        if (!btn || btn.disabled) return;
        const name = btn.dataset.name;
        if (btn.dataset.action === 'edit') handleEditLayout(name);
        else if (btn.dataset.action === 'duplicate') handleDuplicateLayout(name);
        else if (btn.dataset.action === 'delete') handleDeleteLayout(name);
    });
}

function renderRows() {
    const body = panel?.querySelector('#mblBody');
    if (!body) return;
    const isAdmin = authService.isAdmin();
    const cols = isAdmin ? 7 : 6;

    if (state.loadError) {
        body.innerHTML = `<tr><td colspan="${cols}" class="settings-empty mbl-error">Could not load layouts: ${escapeHtml(state.loadError)}</td></tr>`;
        return;
    }

    const q = state.query.trim().toLowerCase();
    const rows = state.layouts
        .filter(l => !q || [l.name, l.modalTitle].some(v => String(v || '').toLowerCase().includes(q)))
        .sort((a, b) => String(a.modalTitle || a.name).localeCompare(String(b.modalTitle || b.name)));

    if (rows.length === 0) {
        const msg = state.layouts.length === 0
            ? 'No layouts yet.'
            : 'No layouts match your search.';
        body.innerHTML = `<tr><td colspan="${cols}" class="settings-empty">${msg}</td></tr>`;
        return;
    }

    body.innerHTML = rows.map(l => renderRow(l, isAdmin)).join('');
}

function renderRow(layout, isAdmin) {
    const mode = layout.mode === 'archive' ? 'archive' : 'service';
    const usage = layoutUsage(layout.name);
    const blockReason = deleteBlockReason(usage);
    const name = escapeHtml(layout.name);
    const title = escapeHtml(layout.modalTitle || layout.name);

    return `
        <tr>
            <td><code class="mbl-name">${name}</code></td>
            <td><strong>${title}</strong></td>
            <td><span class="ip-pill ${mode === 'archive' ? 'tint-purple' : 'tint-blue'}">${mode === 'archive' ? 'Archive' : 'Service'}</span></td>
            <td>${usageCell(usage)}</td>
            <td class="mbl-col-num">${Number(layout.fieldCount) || 0}</td>
            <td class="mbl-nowrap">${formatModified(layout.modified)}</td>
            ${isAdmin ? `
                <td class="mbl-col-actions">
                    <div class="mbl-actions">
                        <button type="button" class="settings-icon-btn" data-action="edit" data-name="${name}" aria-label="Edit ${title} in the builder" title="Edit in builder">${ICON_EDIT}</button>
                        <button type="button" class="settings-icon-btn" data-action="duplicate" data-name="${name}" aria-label="Duplicate ${title}" title="Duplicate">${ICON_COPY}</button>
                        <span class="mbl-btn-wrap" ${blockReason ? `title="${escapeHtml(blockReason)}"` : ''}>
                            <button type="button" class="settings-icon-btn is-delete" data-action="delete" data-name="${name}" aria-label="Delete ${title}" ${blockReason ? 'disabled' : 'title="Delete"'}>${ICON_DELETE}</button>
                        </span>
                    </div>
                </td>` : ''}
        </tr>
    `;
}

/** "2026-09-13 14:05:00" → "09/13/2026 2:05 PM" */
function formatModified(dateStr) {
    if (!dateStr) return '–';
    return escapeHtml(formatInstantUs(dateStr, 'UTC') || String(dateStr));
}

// ============================================================
// USAGE (Löschschutz)
// ============================================================

function layoutUsage(name) {
    const key = String(name || '').toLowerCase();
    const byModal = r => String(r.Modal || '').toLowerCase() === key;
    return {
        serviceTypes: state.serviceTypes.filter(byModal).map(t => t.Service || `Type ${t.ServiceTypesID ?? t.id}`),
        categories: state.categories.filter(byModal).map(c => c.Category || `Category ${c.CategoryID ?? c.id}`),
        builtIn: BUILT_IN_LAYOUTS.has(key)
    };
}

function usageCell(u) {
    const parts = [];
    if (u.serviceTypes.length) parts.push(`<span title="${escapeHtml(u.serviceTypes.join(', '))}">${u.serviceTypes.length} service type${u.serviceTypes.length === 1 ? '' : 's'}</span>`);
    if (u.categories.length) parts.push(`<span title="${escapeHtml(u.categories.join(', '))}">${u.categories.length} archive type${u.categories.length === 1 ? '' : 's'}</span>`);
    if (u.builtIn) parts.push('<span class="ip-pill tint-slate" title="Used as a default layout in the app code">Default</span>');
    return parts.length ? `<div class="mbl-usage">${parts.join('')}</div>` : '<span class="mbl-muted">–</span>';
}

function deleteBlockReason(u) {
    const parts = [];
    if (u.serviceTypes.length) parts.push(`${u.serviceTypes.length} service type${u.serviceTypes.length === 1 ? '' : 's'}`);
    if (u.categories.length) parts.push(`${u.categories.length} archive type${u.categories.length === 1 ? '' : 's'}`);
    if (parts.length) return `Used by ${parts.join(' and ')}`;
    if (u.builtIn) return 'Used as a default layout in the app code';
    return '';
}

// ============================================================
// NEW LAYOUT
// ============================================================

function serviceTypeOptions() {
    return state.serviceTypes
        .map(t => ({ id: t.ServiceTypesID ?? t.id, label: t.Service || `Type ${t.ServiceTypesID ?? t.id}` }))
        .filter(t => t.id != null)
        .sort((a, b) => Number(a.id) - Number(b.id))
        .map(t => `<option value="${escapeHtml(t.id)}">${escapeHtml(t.label)} (${escapeHtml(t.id)})</option>`)
        .join('');
}

function categoryOptions() {
    return [...state.categories]
        .sort((a, b) => (Number(a.CategoryID ?? a.id) || 0) - (Number(b.CategoryID ?? b.id) || 0))
        .map(c => {
            const id = c.CategoryID ?? c.id;
            return `<option value="${escapeHtml(id)}">${escapeHtml(c.Category || 'Unknown')} (${escapeHtml(id)})</option>`;
        })
        .join('');
}

/** Freien Namen finden: base, base_2, base_3 … bzw. base_copy, base_copy2 … */
function freeName(base, suffix = '_') {
    const taken = new Set(state.layouts.map(l => String(l.name).toLowerCase()));
    if (!taken.has(base)) return base;
    for (let i = 2; i < 1000; i++) {
        const candidate = `${base}${suffix}${i}`;
        if (!taken.has(candidate)) return candidate;
    }
    return `${base}${suffix}${Date.now()}`;
}

function buildNewLayout(mode, name, title, form) {
    if (mode === 'archive') {
        return {
            version: 1,
            mode: 'archive',
            name,
            modalTitle: title,
            badge: title,
            categoryId: parseInt(form.querySelector('#mblNewCategory').value, 10) || null,
            headerGradient: form.querySelector('#mblNewGradient').value.trim() || DEFAULT_GRADIENT,
            accentColor: form.querySelector('#mblNewAccent').value.trim() || DEFAULT_ACCENT,
            modalWidth: '900px',
            allowedFileTypes: [],
            sections: [{ id: 'sec_main', fields: [] }],
            behaviors: [
                { name: 'archive-print-label', position: 'header' },
                { name: 'archive-documents' },
                'archive-tags',
                'archive-links'
            ],
            defaults: {}
        };
    }
    const typeCode = form.querySelector('#mblNewType').value;
    return {
        version: 1,
        name,
        modalTitle: title,
        prefix: name,
        serviceTypeCode: typeCode ? Number(typeCode) : null,
        options: { showDownloadAll: true, showEmailButton: false },
        sections: [
            { id: 'sec_music', title: 'Music Selection', columns: 2, collapsible: false, fields: [] },
            {
                id: 'sec_notes', title: 'Notes', columns: 1, collapsible: false,
                fields: [{ id: 'Bemerkung', type: 'textarea', label: 'Notes', dbKey: 'Bemerkung', column: 0 }]
            }
        ],
        behaviors: [],
        defaults: {}
    };
}

function handleAddLayout() {
    const bodyHtml = `
        <div class="mbl-form" id="mblNewForm">
            <div class="field-group">
                <label for="mblNewMode">Mode</label>
                <select id="mblNewMode" class="field-select">
                    <option value="service">Service</option>
                    <option value="archive">Archive</option>
                </select>
            </div>
            <div class="field-group">
                <label for="mblNewTitle">Modal title</label>
                <input type="text" id="mblNewTitle" class="field-input" placeholder="e.g., Liturgy of the Word" autocomplete="off">
            </div>
            <div class="field-group" id="mblNewNameGroup" hidden>
                <label for="mblNewName">Layout name</label>
                <input type="text" id="mblNewName" class="field-input" autocomplete="off" spellcheck="false">
                <p class="mbl-hint" id="mblNewNameHint">Letters, digits, "_" and "-" only. Existing layouts are never overwritten.</p>
            </div>
            <div class="field-group" id="mblNewServiceFields">
                <label for="mblNewType">Service type</label>
                <select id="mblNewType" class="field-select">
                    <option value="">– Select –</option>
                    ${serviceTypeOptions()}
                </select>
            </div>
            <div id="mblNewArchiveFields" class="mbl-form-group" hidden>
                <div class="field-group">
                    <label for="mblNewCategory">Category</label>
                    <select id="mblNewCategory" class="field-select">${categoryOptions()}</select>
                </div>
                <div class="field-group">
                    <label for="mblNewGradient">Header gradient</label>
                    <input type="text" id="mblNewGradient" class="field-input" value="${DEFAULT_GRADIENT}" placeholder="${DEFAULT_GRADIENT}">
                </div>
                <div class="field-group">
                    <label for="mblNewAccent">Accent color</label>
                    <input type="text" id="mblNewAccent" class="field-input" value="${DEFAULT_ACCENT}" placeholder="${DEFAULT_ACCENT}">
                </div>
            </div>
        </div>
    `;

    showModal('New layout', bodyHtml, async () => {
        const form = document.getElementById('mblNewForm');
        if (!form) return false;
        const mode = form.querySelector('#mblNewMode').value;
        const title = form.querySelector('#mblNewTitle').value.trim();
        const nameGroup = form.querySelector('#mblNewNameGroup');
        const nameInput = form.querySelector('#mblNewName');
        const hint = form.querySelector('#mblNewNameHint');

        if (!title) {
            notify.error('Modal title is required');
            return false;
        }

        // Name: aus dem Titel abgeleitet, außer das Namensfeld ist sichtbar (nach Kollision)
        const name = nameGroup.hidden ? toLayoutName(title) : toLayoutName(nameInput.value);
        const askForName = (message) => {
            nameGroup.hidden = false;
            nameInput.value = freeName(name || toLayoutName(title) || 'layout');
            hint.textContent = `${message} Choose a different name.`;
            hint.classList.add('mbl-hint-error');
            nameInput.focus();
            nameInput.select();
            notify.error(message);
            return false;
        };

        if (!name) return askForName('The title gives no usable layout name.');
        if (state.layouts.some(l => String(l.name).toLowerCase() === name)) {
            return askForName(`A layout named "${name}" already exists.`);
        }

        try {
            await saveLayout(name, buildNewLayout(mode, name, title, form), { create: true });
        } catch (e) {
            if (e.code === 'LAYOUT_EXISTS' || e.status === 409) {
                await reload();
                return askForName(e.message.endsWith('.') ? e.message : `${e.message}.`);
            }
            logger.error('[SettingsModalBuilder] Create failed:', e);
            notify.error(`Could not create layout: ${e.message}`);
            return false;
        }

        invalidateLayoutCache(name);
        await reload();
        notify.success(`Layout "${title}" created as "${name}"`);
    }, { saveLabel: 'Create' });

    // Felder je Modus umschalten
    const modeSelect = document.getElementById('mblNewMode');
    modeSelect?.addEventListener('change', () => {
        const isArchive = modeSelect.value === 'archive';
        const service = document.getElementById('mblNewServiceFields');
        const archive = document.getElementById('mblNewArchiveFields');
        if (service) service.hidden = isArchive;
        if (archive) archive.hidden = !isArchive;
    });
}

// ============================================================
// EDIT / DUPLICATE / DELETE
// ============================================================

async function handleEditLayout(name) {
    try {
        const { openModalBuilder } = await import('/modules/Settings/ModalBuilder/ModalBuilder.js');
        await openModalBuilder(name, async () => {
            invalidateLayoutCache(name);
            await reload();
        });
    } catch (e) {
        logger.error('[SettingsModalBuilder] Opening the builder failed:', e);
        notify.error(`Could not open the builder: ${e.message}`);
    }
}

async function handleDuplicateLayout(name) {
    let source;
    try {
        source = await fetchLayout(name);
    } catch (e) {
        logger.error('[SettingsModalBuilder] Duplicate: load failed:', e);
        notify.error(`Could not duplicate layout: ${e.message}`);
        return;
    }

    const base = `${toLayoutName(name)}_copy`;
    const baseTitle = `${source.modalTitle || name} (Copy)`;
    let newName = freeName(base, '');

    // Bis zu 5 Versuche, falls parallel ein gleichnamiges Layout entsteht (409)
    for (let attempt = 0; attempt < 5; attempt++) {
        const copy = { ...source, name: newName, modalTitle: baseTitle, version: 1 };
        try {
            await saveLayout(newName, copy, { create: true });
            invalidateLayoutCache(newName);
            await reload();
            notify.success(`Layout duplicated as "${newName}"`);
            return;
        } catch (e) {
            if (e.code === 'LAYOUT_EXISTS' || e.status === 409) {
                await loadLayouts();
                newName = freeName(base, '');
                continue;
            }
            logger.error('[SettingsModalBuilder] Duplicate failed:', e);
            notify.error(`Could not duplicate layout: ${e.message}`);
            return;
        }
    }
    notify.error('Could not find a free name for the copy. Please try again.');
}

async function handleDeleteLayout(name) {
    const layout = state.layouts.find(l => l.name === name);
    const title = layout?.modalTitle || name;

    // Nutzung erneut prüfen — Stammdaten können sich seit dem Rendern geändert haben
    await loadMasterData();
    const reason = deleteBlockReason(layoutUsage(name));
    if (reason) {
        notify.error(`"${title}" cannot be deleted: ${reason}`);
        renderRows();
        return;
    }

    if (!await confirm({
        title: 'Delete layout',
        message: `Delete "${title}" (${name})? This cannot be undone.`,
        confirmText: 'Delete',
        danger: true
    })) return;

    try {
        await deleteLayout(name);
        invalidateLayoutCache(name);
        await reload();
        notify.success(`Layout "${title}" deleted`);
    } catch (e) {
        logger.error('[SettingsModalBuilder] Delete failed:', e);
        notify.error(`Could not delete layout: ${e.message}`);
    }
}
