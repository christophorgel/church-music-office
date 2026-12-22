/**
 * /modules/Settings/SettingsServiceTypes.js
 * Settings → Services → Service Types
 *
 * Stammdaten der Dienst-Arten (Tabelle ServiceTypes). Die Record-ID IST der Typ-Code,
 * auf den Dienste.Auswahl und ServiceTemplates.ServiceType zeigen.
 *
 * Löschschutz:
 *  - Nutzung: Dienste (Auswahl) + Recurring-Vorlagen (ServiceType) werden gezählt.
 *  - PROTECTED_TYPES: Codes, die im Code fest verdrahtet sind — nie löschbar.
 */

import { showModal } from './Settings.js';
import { dataService } from '/src/core/data-service.js';
import { escapeHtml } from '/src/core/utils.js';
import { confirm } from '/src/core/confirmDialog.js';
import { notify } from '/src/core/notifications.js';
import { loadServiceTypes, getTypeShortLabel } from '/src/core/service-types.js';

// Typ-Codes, die im Code wörtlich vorkommen (Stand 13.09.2026, grep Auswahl/typCode).
// Löschen würde diese Stellen ins Leere laufen lassen — daher gesperrt, Grund im Tooltip.
const PROTECTED_TYPES = {
    1:  'Regular Mass: plan generator, cantor availability and suggestions, AI music suggestions',
    5:  'Choir rehearsal: rehearsal autofill and budget planning',
    6:  'Section leader rehearsal: rehearsal autofill and budget planning',
    7:  'Funeral: parish calendar import and funeral contact notification',
    8:  'Wedding: wedding portal, parish calendar import and unpaid marker in Services',
    9:  'Concert: Services list and choir schedule export',
    10: 'School Mass: School Mass permissions, plan generator and repertoire statistics',
    14: 'Stations of the Cross: plan generator skips it on Good Friday',
    15: 'Quinceañera: parish calendar import and unpaid marker in Services',
};

const CATEGORIES = [
    { value: 'service',   label: 'Service',   tint: 'tint-blue' },
    { value: 'rehearsal', label: 'Rehearsal', tint: 'tint-amber' },
    { value: 'special',   label: 'Special',   tint: 'tint-purple' },
];

const FEATURES = [
    { key: 'hasCantor',    label: 'Cantor',           hint: 'Show the cantor assignment column' },
    { key: 'hasColor',     label: 'Liturgical color', hint: 'Show the liturgical color dot' },
    { key: 'hasMusicSent', label: 'Music sent',       hint: 'Clicking an empty status sets "Music sent"' },
    { key: 'hasAbsence',   label: 'Absences',         hint: 'Show the absence tracking column' },
];

const ICON_EDIT = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>';
const ICON_DELETE = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>';
const ICON_LOCK = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>';
const ICON_PLUS = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>';

const state = {
    run: 0,
    types: [],
    usage: null,          // Map<typeId, { services, templates }> — null solange Dienste laden
    query: '',
    layouts: null,        // [{ value, label }] — null solange die Layout-Liste lädt
    layoutsPromise: null,
};

const typeId = (t) => Number(t.ServiceTypesID ?? t.id);

// ServiceTypes hat (Stand 13.09.2026) keine Spalte ShortLabel — der db-proxy verwirft das Feld
// still, service-types.js fällt auf eingebaute Kurznamen zurück. Das Feld wird erst editierbar,
// wenn die Spalte existiert (sql-client liefert jede Spalte, auch mit null).
const hasShortLabelColumn = () => state.types.some(t => Object.prototype.hasOwnProperty.call(t, 'ShortLabel'));
const shortLabelOf = (t) => t.ShortLabel || getTypeShortLabel(typeId(t)) || '';

// License reporting columns (migration 169, church-app: 114). Until they exist the db-proxy would drop the
// fields silently, so the checkboxes only show once the column is there.
const hasLicenseColumns = () => state.types.some(t => Object.prototype.hasOwnProperty.call(t, 'LicenseReportable'));
const isOn = (v) => v === true || v === 1 || v === '1' || v === 'true';
// A new type is reportable, like the column default.
const isReportable = (t) => !t || t.LicenseReportable == null || isOn(t.LicenseReportable);

/** "Features" kommt als JSON-String oder (sql-client) schon als Objekt. */
function parseFeatures(raw) {
    if (!raw) return {};
    if (typeof raw === 'object') return raw;
    try { return JSON.parse(raw); } catch { return {}; }
}

/** Fehler mit Text für den Nutzer (showModal zeigt err.message bei userFacing). */
function userError(message) {
    const err = new Error(message);
    err.userFacing = true;
    return err;
}

/** db-proxy-Write mit res.ok-Prüfung. Der fetch-interceptor pflegt danach den Cache. */
async function proxyWrite(method, id, fields) {
    const url = '/api/db-proxy.php?table=ServiceTypes' + (id != null ? `&id=${encodeURIComponent(id)}` : '');
    let res;
    try {
        res = await fetch(url, {
            method,
            headers: { 'Content-Type': 'application/json' },
            body: fields ? JSON.stringify({ fields }) : undefined,
        });
    } catch {
        throw userError('Network error. Please try again.');
    }
    if (!res.ok) {
        if (res.status === 403) throw userError('Not allowed.');
        if (res.status === 429) throw userError('Too many requests. Please wait a minute and try again.');
        const verb = method === 'DELETE' ? 'delete' : 'save';
        throw userError(`Could not ${verb} the service type (HTTP ${res.status}).`);
    }
    return res.json().catch(() => ({}));
}

// ============================================================
// INIT
// ============================================================

export async function initServiceTypes(panel) {
    const run = ++state.run;
    state.query = '';

    panel.innerHTML = `
        <div class="settings-page svt-page">
            <header class="settings-page-head">
                <h2>Service Types</h2>
                <p class="settings-page-desc">Kinds of services and rehearsals. The type decides which form opens in Services and which columns are shown.</p>
            </header>
            <div class="toolbar-card">
                <div class="toolbar-row">
                    <div class="toolbar-group">
                        <div class="field-group">
                            <label for="svtSearch">Search</label>
                            <input type="search" id="svtSearch" class="field-input svt-search" placeholder="Name, short name, form…" autocomplete="off">
                        </div>
                    </div>
                    <div class="toolbar-group">
                        <button type="button" class="btn btn-primary" data-action="add">${ICON_PLUS} Add Service Type</button>
                    </div>
                </div>
            </div>
            <div class="settings-table-wrap">
                <table class="data-table svt-table">
                    <thead>
                        <tr>
                            <th class="svt-col-icon"><span class="svt-sr">Icon</span></th>
                            <th>Name</th>
                            <th>Short Name</th>
                            <th>Category</th>
                            <th>Features</th>
                            <th class="svt-col-num">Services</th>
                            <th class="svt-col-actions"><span class="svt-sr">Actions</span></th>
                        </tr>
                    </thead>
                    <tbody><tr><td colspan="7" class="settings-loading">Loading service types…</td></tr></tbody>
                </table>
            </div>
            <p class="svt-foot" aria-live="polite"></p>
        </div>`;

    const root = panel.querySelector('.svt-page');
    bindPage(root);

    const types = await dataService.load('ServiceTypes');
    if (run !== state.run || !root.isConnected) return;
    state.types = types || [];
    state.usage = null;
    renderRows(root);

    // Nutzung nachladen — Tabelle steht schon, Zähler/Löschen folgen.
    state.usage = await computeUsage();
    if (run !== state.run || !root.isConnected) return;
    renderRows(root);

    // Layout-Liste für das Formular im Hintergrund vorbereiten.
    ensureLayouts();
}

async function computeUsage() {
    const [services, templates] = await Promise.all([
        dataService.load('Dienste'),
        dataService.load('ServiceTemplates'),
    ]);
    const usage = new Map();
    const bump = (id, key) => {
        const n = Number(id);
        if (!Number.isFinite(n) || n <= 0) return;
        const u = usage.get(n) || { services: 0, templates: 0 };
        u[key]++;
        usage.set(n, u);
    };
    for (const s of (services || [])) bump(s.Auswahl, 'services');
    for (const t of (templates || [])) bump(t.ServiceType, 'templates');
    return usage;
}

function ensureLayouts() {
    if (state.layoutsPromise) return state.layoutsPromise;
    state.layoutsPromise = (async () => {
        try {
            const resp = await fetch('/api/modal-layouts.php?list=true');
            if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
            const list = await resp.json();
            state.layouts = (Array.isArray(list) ? list : [])
                .filter(l => l.mode !== 'archive')
                .map(l => ({ value: l.name, label: l.modalTitle || l.name }));
        } catch {
            state.layouts = null;
            state.layoutsPromise = null; // nächster Versuch beim nächsten Öffnen
        }
        return state.layouts;
    })();
    return state.layoutsPromise;
}

// ============================================================
// RENDER
// ============================================================

function bindPage(root) {
    root.querySelector('#svtSearch').addEventListener('input', (e) => {
        state.query = e.target.value.trim().toLowerCase();
        renderRows(root);
    });
    root.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-action]');
        if (!btn || btn.disabled) return;
        const item = state.types.find(t => String(typeId(t)) === btn.dataset.id);
        if (btn.dataset.action === 'add') openForm(null, root);
        else if (btn.dataset.action === 'edit' && item) openForm(item, root);
        else if (btn.dataset.action === 'delete' && item) deleteType(item, root);
    });
}

function renderRows(root) {
    const tbody = root.querySelector('.svt-table tbody');
    const foot = root.querySelector('.svt-foot');
    if (!tbody) return;

    const q = state.query;
    const rows = state.types
        .filter(t => t.Service)
        .filter(t => !q || [t.Service, shortLabelOf(t), t.Modal, t.Category, String(typeId(t))]
            .some(v => String(v || '').toLowerCase().includes(q)))
        .sort((a, b) => typeId(a) - typeId(b));

    tbody.innerHTML = rows.length
        ? rows.map(renderRow).join('')
        : `<tr><td colspan="7" class="settings-empty">${q ? 'No service types match your search.' : 'No service types yet.'}</td></tr>`;

    const total = state.types.filter(t => t.Service).length;
    foot.textContent = q ? `${rows.length} of ${total} service types` : `${total} service types`;
}

function renderRow(t) {
    const id = typeId(t);
    const cat = CATEGORIES.find(c => c.value === t.Category);
    const feat = parseFeatures(t.Features);
    const featPills = FEATURES.filter(f => feat[f.key])
        .map(f => `<span class="ip-pill tint-slate">${escapeHtml(f.label)}</span>`).join('')
        + (hasLicenseColumns() && !isReportable(t) ? '<span class="ip-pill tint-amber" title="Services of this type are left out of license reports">Not reported</span>' : '')
        + (isOn(t.LivestreamDefault) ? '<span class="ip-pill tint-slate" title="Services of this type count as livestreamed unless set otherwise">Livestreamed</span>' : '');

    const protectedReason = PROTECTED_TYPES[id];
    const usage = state.usage?.get(id) || { services: 0, templates: 0 };
    const usageKnown = state.usage !== null;

    let deleteBlock = '';
    if (protectedReason) deleteBlock = `Used in code (${protectedReason}). Cannot be deleted.`;
    else if (!usageKnown) deleteBlock = 'Checking usage…';
    else if (usage.services || usage.templates) deleteBlock = usageText(usage);

    const countCell = !usageKnown
        ? '<span class="svt-muted">…</span>'
        : `${usage.services.toLocaleString('en-US')}${usage.templates ? `<span class="svt-sub">${usage.templates} recurring</span>` : ''}`;

    return `
        <tr>
            <td class="svt-col-icon"><span class="svt-icon ${cat ? cat.tint : 'tint-slate'}">${t.Icon ? escapeHtml(t.Icon) : '<span class="svt-muted">–</span>'}</span></td>
            <td>
                <div class="svt-name">
                    <strong>${escapeHtml(t.Service)}</strong>
                    ${protectedReason ? `<span class="svt-lock" title="${escapeHtml('Used in code: ' + protectedReason)}">${ICON_LOCK}<span class="svt-sr">Used in code</span></span>` : ''}
                </div>
                <span class="svt-sub">#${id}${t.Modal ? ` · Form: ${escapeHtml(t.Modal)}` : ''}</span>
            </td>
            <td>${shortLabelOf(t) ? escapeHtml(shortLabelOf(t)) : '<span class="svt-muted">–</span>'}</td>
            <td>${t.Category ? `<span class="ip-pill ${cat ? cat.tint : 'tint-slate'}">${escapeHtml(cat ? cat.label : t.Category)}</span>` : '<span class="svt-muted">–</span>'}</td>
            <td><div class="svt-features">${featPills || '<span class="svt-muted">–</span>'}</div></td>
            <td class="svt-col-num">${countCell}</td>
            <td class="svt-col-actions">
                <div class="svt-actions">
                    <button type="button" class="settings-icon-btn" data-action="edit" data-id="${id}" aria-label="Edit ${escapeHtml(t.Service)}" title="Edit">${ICON_EDIT}</button>
                    <span class="svt-btn-wrap" ${deleteBlock ? `title="${escapeHtml(deleteBlock)}"` : ''}>
                        <button type="button" class="settings-icon-btn is-delete" data-action="delete" data-id="${id}" aria-label="Delete ${escapeHtml(t.Service)}" ${deleteBlock ? 'disabled' : 'title="Delete"'}>${ICON_DELETE}</button>
                    </span>
                </div>
            </td>
        </tr>`;
}

function usageText(u) {
    const parts = [];
    if (u.services) parts.push(`${u.services} service${u.services === 1 ? '' : 's'}`);
    if (u.templates) parts.push(`${u.templates} recurring service${u.templates === 1 ? '' : 's'}`);
    return `Used by ${parts.join(' and ')}`;
}

// ============================================================
// DELETE
// ============================================================

async function deleteType(item, root) {
    const id = typeId(item);
    if (PROTECTED_TYPES[id]) return;

    // Erneut aus dem Cache zählen — die Tabelle kann seit dem Rendern veraltet sein.
    const usage = (await computeUsage()).get(id);
    if (usage && (usage.services || usage.templates)) {
        notify.error(`${usageText(usage)}. It cannot be deleted.`);
        state.usage = await computeUsage();
        if (root.isConnected) renderRows(root);
        return;
    }

    const ok = await confirm({
        message: `Delete the service type "${item.Service}"?`,
        details: 'It is not used by any service or recurring service.',
        danger: true,
    });
    if (!ok) return;

    try {
        await proxyWrite('DELETE', id);
    } catch (err) {
        notify.error(err.message);
        return;
    }
    notify.success('Service type deleted');
    await refreshAfterWrite(root);
}

async function refreshAfterWrite(root) {
    state.types = (await dataService.load('ServiceTypes')) || [];
    loadServiceTypes(); // zentrale Lookup-Map (service-types.js) neu aufbauen
    if (root.isConnected) renderRows(root);
}

// ============================================================
// FORM
// ============================================================

function layoutOptionsHtml(current) {
    const opts = [{ value: '', label: '— None —' }, ...(state.layouts || [])];
    // Ein gespeichertes Layout, das die Liste nicht (mehr) kennt, bleibt wählbar.
    if (current && !opts.some(o => o.value === current)) opts.push({ value: current, label: `${current} (not found)` });
    return opts.map(o => `<option value="${escapeHtml(o.value)}"${o.value === (current || '') ? ' selected' : ''}>${escapeHtml(o.label)}</option>`).join('');
}

/** Auswahl der Personen mit Rolle (Kantor/Organist) für die Standard-Besetzung. */
function personOptions(roleCol, current) {
    const on = (v) => v === true || v === 1 || v === '1' || v === 'true';
    const people = (dataService.get('Benutzer') || []).map(u => u.fields || u)
        .filter(u => on(u[roleCol]) && (u.Aktiv === undefined || on(u.Aktiv)))
        .sort((a, b) => `${a.Nachname} ${a.Vorname}`.localeCompare(`${b.Nachname} ${b.Vorname}`));
    const cur = String(current || '');
    return `<option value="">— none —</option>` + people.map(u => {
        const id = String(u.BenutzerID || u.id);
        return `<option value="${escapeHtml(id)}"${id === cur ? ' selected' : ''}>${escapeHtml(`${u.Vorname || ''} ${u.Nachname || ''}`.trim())}</option>`;
    }).join('');
}

function openForm(item, root) {
    const isEdit = !!item;
    const id = isEdit ? typeId(item) : null;
    const feat = parseFeatures(item?.Features);
    const currentCat = item?.Category || 'service';
    const catOptions = [...CATEGORIES];
    if (!catOptions.some(c => c.value === currentCat)) catOptions.push({ value: currentCat, label: currentCat });
    const layoutsReady = state.layouts !== null;

    const body = `
        <div class="svt-form">
            ${isEdit && PROTECTED_TYPES[id] ? `<p class="svt-note">${ICON_LOCK} Type #${id} is used in code (${escapeHtml(PROTECTED_TYPES[id])}). You can rename it, but it cannot be deleted.</p>` : ''}
            <div class="svt-form-grid">
                <div class="field-group svt-span-2">
                    <label for="svtName">Name *</label>
                    <input type="text" id="svtName" class="field-input" value="${escapeHtml(item?.Service || '')}" placeholder="e.g. Choir Rehearsal" maxlength="255">
                </div>
                <div class="field-group">
                    <label for="svtShort">Short name</label>
                    ${hasShortLabelColumn()
                        ? `<input type="text" id="svtShort" class="field-input" value="${escapeHtml(item?.ShortLabel || '')}" placeholder="e.g. Vigil" maxlength="20">
                           <span class="svt-hint">Used in compact views such as the iPad app.</span>`
                        : `<input type="text" id="svtShort" class="field-input" value="${escapeHtml(item ? shortLabelOf(item) : '')}" readonly>
                           <span class="svt-hint">Built-in short name for compact views. It cannot be changed yet.</span>`}
                </div>
                <div class="field-group">
                    <label for="svtIcon">Icon</label>
                    <input type="text" id="svtIcon" class="field-input svt-icon-input" value="${escapeHtml(item?.Icon || '')}" maxlength="8" aria-describedby="svtIconHint">
                    <span class="svt-hint" id="svtIconHint">One emoji or symbol for lists and calendars.</span>
                </div>
                <div class="field-group">
                    <label for="svtCategory">Category</label>
                    <select id="svtCategory" class="field-select">
                        ${catOptions.map(c => `<option value="${escapeHtml(c.value)}"${c.value === currentCat ? ' selected' : ''}>${escapeHtml(c.label)}</option>`).join('')}
                    </select>
                </div>
                <div class="field-group">
                    <label for="svtModal">Form</label>
                    <select id="svtModal" class="field-select" ${layoutsReady ? '' : 'disabled'}>
                        ${layoutsReady ? layoutOptionsHtml(item?.Modal) : '<option>Loading forms…</option>'}
                    </select>
                    <span class="svt-hint">Opens when a service of this type is clicked.</span>
                </div>
            </div>
            <div class="svt-form-grid">
                <div class="field-group">
                    <label for="svtDefCantor">Default cantor</label>
                    <select id="svtDefCantor" class="field-select">${personOptions('Kantor', item?.DefaultCantorID)}</select>
                    <span class="svt-hint">Filled in when a new service of this type is created.</span>
                </div>
                <div class="field-group">
                    <label for="svtDefOrganist">Default organist</label>
                    <select id="svtDefOrganist" class="field-select">${personOptions('Organist', item?.DefaultOrganistID)}</select>
                </div>
            </div>
            <fieldset class="svt-features-set">
                <legend>Features</legend>
                ${FEATURES.map(f => `
                    <label class="checkbox-inline svt-feature">
                        <input type="checkbox" data-feature="${f.key}" ${feat[f.key] ? 'checked' : ''}>
                        <span><strong>${escapeHtml(f.label)}</strong> <span class="svt-hint">${escapeHtml(f.hint)}</span></span>
                    </label>`).join('')}
            </fieldset>
            ${hasLicenseColumns() ? `
            <fieldset class="svt-features-set">
                <legend>License reporting</legend>
                <label class="checkbox-inline svt-feature">
                    <input type="checkbox" id="svtReportable" ${isReportable(item) ? 'checked' : ''}>
                    <span><strong>Include in license reports</strong> <span class="svt-hint">Music of these services is listed in Insights → Licensing</span></span>
                </label>
                <label class="checkbox-inline svt-feature">
                    <input type="checkbox" id="svtLivestream" ${isOn(item?.LivestreamDefault) ? 'checked' : ''}>
                    <span><strong>Livestreamed by default</strong> <span class="svt-hint">For reporting purposes only. Can be changed per service.</span></span>
                </label>
            </fieldset>` : ''}
        </div>`;

    showModal(isEdit ? 'Edit Service Type' : 'Add Service Type', body, async () => {
        const modalSel = document.getElementById('svtModal');
        const features = { ...feat };
        document.querySelectorAll('.svt-form [data-feature]').forEach(cb => { features[cb.dataset.feature] = cb.checked; });

        const fields = {
            Service: document.getElementById('svtName').value.trim(),
            Icon: document.getElementById('svtIcon').value.trim() || null,
            Category: document.getElementById('svtCategory').value || 'service',
            // Layout-Liste noch nicht da → bestehenden Wert nicht überschreiben
            Modal: modalSel.disabled ? (item?.Modal || null) : (modalSel.value || null),
            Features: JSON.stringify(features),
            DefaultCantorID: Number(document.getElementById('svtDefCantor').value) || null,
            DefaultOrganistID: Number(document.getElementById('svtDefOrganist').value) || null,
        };
        if (hasShortLabelColumn()) fields.ShortLabel = document.getElementById('svtShort').value.trim() || null;
        if (hasLicenseColumns()) {
            fields.LicenseReportable = document.getElementById('svtReportable').checked;
            fields.LivestreamDefault = document.getElementById('svtLivestream').checked;
        }
        if (!fields.Service) {
            notify.error('Name is required');
            document.getElementById('svtName').focus();
            return false;
        }

        await proxyWrite(isEdit ? 'PUT' : 'POST', id, fields);
        notify.success(isEdit ? 'Service type updated' : 'Service type created');
        await refreshAfterWrite(root);
    }, { saveLabel: isEdit ? 'Save' : 'Create' });

    // A new rehearsal type starts outside the license report, like the existing ones.
    if (!isEdit) {
        document.getElementById('svtCategory')?.addEventListener('change', (e) => {
            const box = document.getElementById('svtReportable');
            if (box) box.checked = e.target.value !== 'rehearsal';
        });
    }

    if (!layoutsReady) {
        // Genau dieses Formular befüllen — nicht ein inzwischen neu geöffnetes.
        const selAtOpen = document.getElementById('svtModal');
        ensureLayouts().then(() => {
            if (!selAtOpen || !selAtOpen.isConnected) return;
            if (state.layouts === null) {
                selAtOpen.innerHTML = '<option>Forms could not be loaded</option>';
                return; // bleibt disabled → Speichern behält den bisherigen Wert
            }
            selAtOpen.innerHTML = layoutOptionsHtml(item?.Modal);
            selAtOpen.disabled = false;
        });
    }
}
