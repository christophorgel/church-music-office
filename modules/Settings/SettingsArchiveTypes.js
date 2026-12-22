/**
 * /modules/Settings/SettingsArchiveTypes.js
 * Settings → Library → Archive Types (Tabelle Category)
 *
 * Die Hierarchie steckt im NAMEN („Liturgy (Alleluia)" liegt unter „Liturgy") — Regeln
 * und Anzeige kommen aus src/core/archive-helpers.js. Die Seite zeigt deshalb einen Baum.
 *
 * Schutz:
 *  - Löschen nur ohne Werke (Works.CategoryID), ohne Unterrubriken und ohne Code-Bezug.
 *  - CODE_NAMES: Namen, die der Code wörtlich nachschlägt → Umbenennen nur nach Rückfrage.
 *  - CODE_IDS: IDs, die serverseitig fest verdrahtet sind → nie löschbar.
 */

import { showModal } from './Settings.js';
import { dataService } from '/src/core/data-service.js';
import { escapeHtml } from '/src/core/utils.js';
import { confirm } from '/src/core/confirmDialog.js';
import { notify } from '/src/core/notifications.js';
import {
    categoryId, categoryDisplayLabel, categoryParentName, isSubCategory, isContainerOnly,
} from '/src/core/archive-helpers.js';

// Kategorienamen (klein), die der Code wörtlich verwendet (Stand 13.09.2026):
// MusicFieldRegistry-Slugs (Dienst-Formulare), archive-helpers (Rubriken), Feldregeln
// (src/core/archive-completion/rules.js + Spiegel api/completion-rules-lib.php), MassSettingLoader,
// ModalLayoutRenderer, ArchiveImporter.
const CODE_NAMES = {
    'choir': 'Service form music slots (anthems, choir pieces) look this category up by the name "choir".',
    'hymntune': 'Hymn slots in service forms look this category up by the name "hymntune".',
    'liturgy': 'Parent of all "Liturgy (…)" subcategories, group-only in assignment menus, and mass-part slots filter by "liturgy".',
    'liturgy (responsorial psalm)': 'Psalm slots find it by its short name "Responsorial Psalm" (alias "psalm").',
    'liturgy (alleluia verse)': 'The Gospel Acclamation slot looks it up as "alleluia" (alias); the field rules (archive-completion/rules.js) require a refrain for it.',
    'liturgy (alleluia refrain)': 'Alleluia refrains (congregation) are looked up by this exact name in service forms and in the work dialog / archive importer.',
    'liturgy (mass settings)': 'The Mass Settings list is read from this exact category name.',
    'organ': 'Parent of all "Organ (…)" subcategories, organ slots filter by "organ", and the field rules (archive-completion/rules.js) use it.',
    'organ +': 'Kept separate from organ slots by name; own field rules (archive-completion/rules.js, used by the work dialog and the archive importer).',
    'organ (4 hands & feet)': 'Kept separate from organ slots by name; own field rules (archive-completion/rules.js).',
    'organ (literature)': 'The pieces editor hides its Liturgical Year column for this exact name.',
    'organ (hymn tune playing)': 'Own field rules (archive-completion/rules.js) use this exact name.',
    'piano': 'Parent of "Piano +" and field rules (archive-completion/rules.js).',
    'piano +': 'Collection-wide instruments field (archive-completion/rules.js).',
    'liturgy (gregorian chant)': 'Sunday chant volumes; Schola lookups and field rules (archive-completion/rules.js).',
    'liturgy (communion)': 'Anthem slots find it by its short name "Communion"; Schola chant category.',
    'liturgy (introit)': 'The Introit slot finds it by its short name "Introit"; Schola chant category.',
    'liturgy (gradual)': 'Schola chant category (looked up by short name).',
    'liturgy (offertory)': 'Schola chant category (looked up by short name).',
    'liturgy (alleluia (gregorian))': 'Schola chant category (looked up by short name).',
    'other': 'Instrument slots (processional, flowers, wedding/funeral music) look this category up by name.',
};

// Kategorie-IDs, die in API-Abfragen fest stehen (Works.CategoryID = …).
const CODE_IDS = {
    1: 'AI repertoire suggestions',
    2: 'AI organ suggestions',
    4: 'hymn linking and AI hymn suggestions',
    12: 'AI organ suggestions',
    13: 'AI organ suggestions',
};

const ICON_EDIT = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>';
const ICON_DELETE = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>';
const ICON_LOCK = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>';
const ICON_PLUS = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>';

const state = {
    run: 0,
    categories: [],
    workCounts: null,     // Map<categoryId, number> — null solange Works laden
    query: '',
    layouts: null,        // [{ value, label }] der Archiv-Layouts — null solange nicht geladen
    layoutsPromise: null,
};

const catKey = (c) => String(categoryId(c));
const nameKey = (c) => String(c?.Category || '').trim().toLowerCase();

function userError(message) {
    const err = new Error(message);
    err.userFacing = true;
    return err;
}

/** db-proxy-Write mit res.ok-Prüfung. Der fetch-interceptor pflegt danach den Cache. */
async function proxyWrite(method, id, fields) {
    const url = '/api/db-proxy.php?table=Category' + (id != null ? `&id=${encodeURIComponent(id)}` : '');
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
        throw userError(`Could not ${verb} the archive type (HTTP ${res.status}).`);
    }
    return res.json().catch(() => ({}));
}

// ============================================================
// BAUM
// ============================================================

/** Rubriken + direkt darunter ihre Unterrubriken (Zuordnung über categoryParentName). */
function buildTree(categories) {
    const byName = (a, b) => (a.Category || '').localeCompare(b.Category || '');
    const list = (categories || []).filter(c => c.Category);
    const roots = new Map();
    for (const c of list) {
        if (!isSubCategory(c)) roots.set(nameKey(c), { cat: c, children: [] });
    }
    const orphans = [];
    for (const c of list) {
        if (!isSubCategory(c)) continue;
        const parent = roots.get(categoryParentName(c).trim().toLowerCase());
        if (parent) parent.children.push(c);
        else orphans.push(c); // Rubrik fehlt (z. B. umbenannt) → oberste Ebene
    }
    for (const c of orphans) roots.set(`orphan:${catKey(c)}`, { cat: c, children: [], orphan: true });
    return [...roots.values()]
        .sort((a, b) => byName(a.cat, b.cat))
        .map(node => ({ ...node, children: node.children.sort(byName) }));
}

function childrenOf(cat) {
    const node = buildTree(state.categories).find(n => catKey(n.cat) === catKey(cat));
    return node ? node.children : [];
}

/** Warum eine Kategorie nicht gelöscht werden darf — oder '' wenn frei. */
function deleteBlockReason(cat, counts) {
    const id = Number(categoryId(cat));
    if (CODE_IDS[id]) return `Used in code (${CODE_IDS[id]}). Cannot be deleted.`;
    if (CODE_NAMES[nameKey(cat)]) return 'Name is used in code. Cannot be deleted.';
    const kids = childrenOf(cat);
    if (kids.length) return `Has ${kids.length} subcategor${kids.length === 1 ? 'y' : 'ies'}. Delete or move them first.`;
    if (!counts) return 'Checking usage…';
    const n = counts.get(catKey(cat)) || 0;
    if (n) return `Used by ${n.toLocaleString('en-US')} work${n === 1 ? '' : 's'}`;
    return '';
}

// ============================================================
// INIT
// ============================================================

export async function initArchiveTypes(panel) {
    const run = ++state.run;
    state.query = '';

    panel.innerHTML = `
        <div class="settings-page art-page">
            <header class="settings-page-head">
                <h2>Archive Types</h2>
                <p class="settings-page-desc">Categories of the music archive. A category named "Parent (Sub)" or "Parent +" appears under its parent.</p>
            </header>
            <div class="toolbar-card">
                <div class="toolbar-row">
                    <div class="toolbar-group">
                        <div class="field-group">
                            <label for="artSearch">Search</label>
                            <input type="search" id="artSearch" class="field-input art-search" placeholder="Name or form…" autocomplete="off">
                        </div>
                    </div>
                    <div class="toolbar-group">
                        <button type="button" class="btn btn-primary" data-action="add">${ICON_PLUS} Add Archive Type</button>
                    </div>
                </div>
            </div>
            <div class="settings-table-wrap">
                <table class="data-table art-table">
                    <thead>
                        <tr>
                            <th class="art-col-icon"><span class="art-sr">Icon</span></th>
                            <th>Name</th>
                            <th>Form</th>
                            <th class="art-col-num">Works</th>
                            <th class="art-col-actions"><span class="art-sr">Actions</span></th>
                        </tr>
                    </thead>
                    <tbody><tr><td colspan="5" class="settings-loading">Loading archive types…</td></tr></tbody>
                </table>
            </div>
            <p class="art-foot" aria-live="polite"></p>
        </div>`;

    const root = panel.querySelector('.art-page');
    bindPage(root);

    const categories = await dataService.load('Category');
    if (run !== state.run || !root.isConnected) return;
    state.categories = categories || [];
    state.workCounts = null;
    renderRows(root);

    const counts = await countWorks();
    if (run !== state.run || !root.isConnected) return;
    state.workCounts = counts;
    renderRows(root);

    ensureLayouts();
}

async function countWorks() {
    const works = await dataService.load('Works');
    const counts = new Map();
    for (const w of (works || [])) {
        const id = w.CategoryID;
        if (id === null || id === undefined || id === '') continue;
        counts.set(String(id), (counts.get(String(id)) || 0) + 1);
    }
    return counts;
}

function ensureLayouts() {
    if (state.layoutsPromise) return state.layoutsPromise;
    state.layoutsPromise = (async () => {
        try {
            const resp = await fetch('/api/modal-layouts.php?list=true');
            if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
            const list = await resp.json();
            state.layouts = (Array.isArray(list) ? list : [])
                .filter(l => l.mode === 'archive')
                .map(l => ({ value: l.name, label: l.modalTitle || l.name }));
        } catch {
            state.layouts = null;
            state.layoutsPromise = null;
        }
        return state.layouts;
    })();
    return state.layoutsPromise;
}

// ============================================================
// RENDER
// ============================================================

function bindPage(root) {
    root.querySelector('#artSearch').addEventListener('input', (e) => {
        state.query = e.target.value.trim().toLowerCase();
        renderRows(root);
    });
    root.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-action]');
        if (!btn || btn.disabled) return;
        const cat = state.categories.find(c => catKey(c) === btn.dataset.id);
        if (btn.dataset.action === 'add') openForm(null, root);
        else if (btn.dataset.action === 'edit' && cat) openForm(cat, root);
        else if (btn.dataset.action === 'delete' && cat) deleteCategory(cat, root);
    });
}

function renderRows(root) {
    const tbody = root.querySelector('.art-table tbody');
    const foot = root.querySelector('.art-foot');
    if (!tbody) return;

    const q = state.query;
    const hit = (c) => !q || [c.Category, c.Modal].some(v => String(v || '').toLowerCase().includes(q));
    const tree = buildTree(state.categories);

    const rows = [];
    for (const node of tree) {
        const kids = node.children.filter(hit);
        // Rubrik bleibt sichtbar, wenn eine Unterrubrik passt — sonst hinge die Zeile in der Luft.
        if (!hit(node.cat) && !kids.length) continue;
        rows.push(renderRow(node.cat, { children: node.children, orphan: node.orphan }));
        // Passt die Rubrik selbst, alle Unterrubriken zeigen — sonst nur die Treffer.
        const shown = !q || hit(node.cat) ? node.children : kids;
        for (const c of shown) rows.push(renderRow(c, { isChild: true }));
    }

    tbody.innerHTML = rows.length
        ? rows.join('')
        : `<tr><td colspan="5" class="settings-empty">${q ? 'No archive types match your search.' : 'No archive types yet.'}</td></tr>`;

    const total = state.categories.filter(c => c.Category).length;
    foot.textContent = `${total} archive types`;
}

function renderRow(cat, { isChild = false, children = [], orphan = false } = {}) {
    const id = catKey(cat);
    const counts = state.workCounts;
    const own = counts ? (counts.get(id) || 0) : null;
    const familyTotal = counts && children.length
        ? children.reduce((sum, c) => sum + (counts.get(catKey(c)) || 0), 0)
        : 0;

    const label = isChild ? categoryDisplayLabel(cat).replace(/^↳\s*/, '') : cat.Category;
    const codeReason = CODE_NAMES[nameKey(cat)];
    const block = deleteBlockReason(cat, counts);

    const pills = [];
    if (isContainerOnly(cat)) pills.push('<span class="ip-pill tint-slate" title="Works are assigned to its subcategories only">Group</span>');
    if (orphan) pills.push(`<span class="ip-pill tint-amber" title="${escapeHtml(`No category named "${categoryParentName(cat)}" exists`)}">Parent missing</span>`);

    const worksCell = own === null
        ? '<span class="art-muted">…</span>'
        : `${own.toLocaleString('en-US')}${familyTotal ? `<span class="art-sub">+${familyTotal.toLocaleString('en-US')} in subcategories</span>` : ''}`;

    return `
        <tr class="${isChild ? 'art-child' : 'art-root'}">
            <td class="art-col-icon"><span class="art-icon">${cat.Icon ? escapeHtml(cat.Icon) : '<span class="art-muted">–</span>'}</span></td>
            <td>
                <div class="art-name">
                    ${isChild ? '<span class="art-branch" aria-hidden="true"></span>' : ''}
                    <strong>${escapeHtml(label)}</strong>
                    ${codeReason ? `<span class="art-lock" title="${escapeHtml('Name used in code: ' + codeReason)}">${ICON_LOCK}<span class="art-sr">Name used in code</span></span>` : ''}
                    ${pills.join('')}
                </div>
                ${isChild ? `<span class="art-sub art-indent">${escapeHtml(cat.Category)}</span>` : ''}
            </td>
            <td>${cat.Modal ? escapeHtml(cat.Modal) : '<span class="art-muted">–</span>'}</td>
            <td class="art-col-num">${worksCell}</td>
            <td class="art-col-actions">
                <div class="art-actions">
                    <button type="button" class="settings-icon-btn" data-action="edit" data-id="${escapeHtml(id)}" aria-label="Edit ${escapeHtml(cat.Category)}" title="Edit">${ICON_EDIT}</button>
                    <span class="art-btn-wrap" ${block ? `title="${escapeHtml(block)}"` : ''}>
                        <button type="button" class="settings-icon-btn is-delete" data-action="delete" data-id="${escapeHtml(id)}" aria-label="Delete ${escapeHtml(cat.Category)}" ${block ? 'disabled' : 'title="Delete"'}>${ICON_DELETE}</button>
                    </span>
                </div>
            </td>
        </tr>`;
}

// ============================================================
// DELETE
// ============================================================

async function deleteCategory(cat, root) {
    // Aus dem Cache neu zählen — die Tabelle kann seit dem Rendern veraltet sein.
    const counts = await countWorks();
    const block = deleteBlockReason(cat, counts);
    if (block) {
        notify.error(block);
        state.workCounts = counts;
        if (root.isConnected) renderRows(root);
        return;
    }

    const ok = await confirm({
        message: `Delete the archive type "${cat.Category}"?`,
        details: 'No works are assigned to it.',
        danger: true,
    });
    if (!ok) return;

    try {
        await proxyWrite('DELETE', categoryId(cat));
    } catch (err) {
        notify.error(err.message);
        return;
    }
    notify.success('Archive type deleted');
    await reloadFromCache(root);
}

async function reloadFromCache(root) {
    state.categories = (await dataService.load('Category')) || [];
    if (root.isConnected) renderRows(root);
}

// ============================================================
// FORM
// ============================================================

function layoutOptionsHtml(current) {
    const opts = [{ value: '', label: '— None —' }, ...(state.layouts || [])];
    if (current && !opts.some(o => o.value === current)) opts.push({ value: current, label: `${current} (not found)` });
    return opts.map(o => `<option value="${escapeHtml(o.value)}"${o.value === (current || '') ? ' selected' : ''}>${escapeHtml(o.label)}</option>`).join('');
}

/**
 * Rückfrage vor einer Umbenennung, die Code-Bezüge oder die Hierarchie bricht.
 * @returns {Promise<boolean>} true = speichern
 */
async function confirmRename(cat, newName) {
    const oldName = cat.Category || '';
    if (oldName.trim().toLowerCase() === newName.trim().toLowerCase()) return true;

    const problems = [];
    const codeReason = CODE_NAMES[nameKey(cat)];
    if (codeReason) problems.push(codeReason);

    const kids = childrenOf(cat);
    if (kids.length) {
        problems.push(`${kids.length} subcategor${kids.length === 1 ? 'y' : 'ies'} (${kids.map(k => k.Category).join(', ')}) will no longer appear under it unless you rename them too.`);
    }
    if (isSubCategory(cat)) {
        const parent = categoryParentName(cat);
        const stillUnder = isSubCategory({ Category: newName }) && categoryParentName({ Category: newName }).toLowerCase() === parent.toLowerCase();
        if (!stillUnder) problems.push(`It will no longer appear under "${parent}".`);
    }
    if (!problems.length) return true;

    return confirm({
        title: 'Rename archive type?',
        message: `Renaming "${oldName}" to "${newName}" can break things:`,
        details: problems.join(' '),
        confirmText: 'Rename anyway',
        danger: true,
    });
}

function openForm(cat, root) {
    const isEdit = !!cat;
    const codeReason = isEdit ? CODE_NAMES[nameKey(cat)] : null;
    const layoutsReady = state.layouts !== null;

    const body = `
        <div class="art-form">
            ${codeReason ? `<p class="art-note">${ICON_LOCK} <span><strong>Name used in code.</strong> ${escapeHtml(codeReason)} Renaming asks for confirmation.</span></p>` : ''}
            <div class="art-form-grid">
                <div class="field-group art-span-2">
                    <label for="artName">Name *</label>
                    <input type="text" id="artName" class="field-input" value="${escapeHtml(cat?.Category || '')}" placeholder="e.g. Choir or Liturgy (Hymns)" maxlength="255" aria-describedby="artNameHint">
                    <span class="art-hint" id="artNameHint">Use "Parent (Sub)" to place it under an existing category.</span>
                </div>
                <div class="field-group">
                    <label for="artIcon">Icon</label>
                    <input type="text" id="artIcon" class="field-input art-icon-input" value="${escapeHtml(cat?.Icon || '')}" maxlength="8">
                    <span class="art-hint">One emoji or symbol for lists and filters.</span>
                </div>
                <div class="field-group">
                    <label for="artModal">Form</label>
                    <select id="artModal" class="field-select" ${layoutsReady ? '' : 'disabled'}>
                        ${layoutsReady ? layoutOptionsHtml(cat?.Modal) : '<option>Loading forms…</option>'}
                    </select>
                    <span class="art-hint">Archive form that opens for works in this category.</span>
                </div>
            </div>
            <p class="art-parent" id="artParent" aria-live="polite"></p>
        </div>`;

    showModal(isEdit ? 'Edit Archive Type' : 'Add Archive Type', body, async () => {
        const modalSel = document.getElementById('artModal');
        const fields = {
            Category: document.getElementById('artName').value.trim(),
            Icon: document.getElementById('artIcon').value.trim() || null,
            Modal: modalSel.disabled ? (cat?.Modal || null) : (modalSel.value || null),
        };
        if (!fields.Category) {
            notify.error('Name is required');
            document.getElementById('artName').focus();
            return false;
        }
        const duplicate = state.categories.find(c => nameKey(c) === fields.Category.toLowerCase() && (!isEdit || catKey(c) !== catKey(cat)));
        if (duplicate) {
            notify.error(`An archive type named "${duplicate.Category}" already exists`);
            return false;
        }
        if (isEdit && !(await confirmRename(cat, fields.Category))) return false;

        await proxyWrite(isEdit ? 'PUT' : 'POST', isEdit ? categoryId(cat) : null, fields);
        notify.success(isEdit ? 'Archive type updated' : 'Archive type created');
        await reloadFromCache(root);
    }, { saveLabel: isEdit ? 'Save' : 'Create' });

    // Live-Hinweis, wo die Kategorie im Baum landet.
    const nameInput = document.getElementById('artName');
    const parentOut = document.getElementById('artParent');
    if (nameInput && parentOut) {
        const update = () => {
            const probe = { Category: nameInput.value.trim() };
            if (!probe.Category || !isSubCategory(probe)) {
                parentOut.textContent = probe.Category ? 'Top-level category.' : '';
                return;
            }
            const parent = categoryParentName(probe);
            const exists = state.categories.some(c => nameKey(c) === parent.toLowerCase());
            parentOut.textContent = exists
                ? `Appears under "${parent}" as "${categoryDisplayLabel(probe).replace(/^↳\s*/, '')}".`
                : `Parent "${parent}" does not exist yet — it will be shown at the top level.`;
        };
        nameInput.addEventListener('input', update);
        update();
    }

    if (!layoutsReady) {
        const selAtOpen = document.getElementById('artModal');
        ensureLayouts().then(() => {
            if (!selAtOpen || !selAtOpen.isConnected) return;
            if (state.layouts === null) {
                selAtOpen.innerHTML = '<option>Forms could not be loaded</option>';
                return;
            }
            selAtOpen.innerHTML = layoutOptionsHtml(cat?.Modal);
            selAtOpen.disabled = false;
        });
    }
}
