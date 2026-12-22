/**
 * /modules/Settings/Instruments/Instruments.js — Menü „Instruments" (seit 18.10.2026, nur oberster Admin).
 * Instrumenten-Kartei der Pfarrei: Orgel, Klaviere, Flügel, E-Piano, Cembalo mit Stammdaten, Wartungs-/Stimmhistorie,
 * nächster Fälligkeit (überfällig rot, in ≤ 30 Tagen gelb; Liste sortiert „due first"), Dokumenten (Verträge, Rechnungen,
 * Gutachten, Handbücher, Fotos) und Kosten je Haushaltsjahr (Juli–Juni). Server: api/instruments-maintenance.php.
 * Lebenszyklus: init() rendert bei jedem Besuch aus `state` neu. Keine Views, daher kein help.setView().
 */
import { notify } from '/src/core/notifications.js';
import { logger } from '/src/core/logger.js';
import { escapeHtml } from '/src/core/utils.js';
import { confirm } from '/src/core/confirmDialog.js';
import { modalManager } from '/src/components/modal-manager.js';
import { formatDay, formatInstant, daysBetween } from '/src/core/parish-time.js';
import { attachUsDateInput } from '/src/core/us-datetime.js';

const API = '/api/instruments-maintenance.php';
const TYPE_ICON = { organ: '🎹', piano: '🎹', grand: '🎹', digital: '🎛️', harpsichord: '🎼', other: '🎵' };
const DUE = {
    overdue: { label: 'Overdue', tint: 'tint-red' },
    'due-soon': { label: 'Due soon', tint: 'tint-amber' },
    ok: { label: 'Up to date', tint: 'tint-green' },
    none: { label: 'No schedule', tint: 'tint-gray' },
};
const UPLOAD_ACCEPT = '.pdf,.jpg,.jpeg,.png,.webp,.docx,.doc,.xlsx,.txt';

const state = {
    inactive: false, type: '', q: '',
    list: [], counts: { active: 0, inactive: 0 }, types: {}, serviceKinds: {}, docKinds: {}, dueSoonDays: 30, today: '', root: null,
};
const esc = (v) => escapeHtml(v == null ? '' : String(v));
const money = (n) => '$' + Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
const fmtDate = (d) => (d ? formatDay(String(d).slice(0, 10), 'medium') : '');
const fmtStamp = (x) => (x ? formatInstant(x, undefined, 'UTC') : '');   // created_at/modified_at schreibt PHP in UTC
const fmtSize = (n) => { n = Number(n || 0); return n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`; };
const pill = (status) => { const d = DUE[status] || DUE.none; return `<span class="ip-pill ${d.tint}">${d.label}</span>`; };
const typeLabel = (t) => state.types[t] || t || '';
const sub = (i) => [typeLabel(i.Type), i.Location, [i.Maker, i.Model].filter(Boolean).join(' '), i.Year].filter(Boolean).join(' · ');
/** „in 12 days" / „3 days overdue" / „today" */
const dueWords = (due) => {
    if (!due || !state.today) return '';
    const days = daysBetween(state.today, due);
    if (days === 0) return 'today';
    return days > 0 ? `in ${days} day${days === 1 ? '' : 's'}` : `${-days} day${days === -1 ? '' : 's'} overdue`;
};

async function api(qs) {
    const r = await fetch(`${API}?${qs}`, { credentials: 'same-origin' });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
    return d;
}
async function post(body) {
    const r = await fetch(API, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
    return d;
}
async function upload(fd) {
    const r = await fetch(API, { method: 'POST', credentials: 'same-origin', body: fd });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
    return d;
}

// ============================================================
// SEITE
// ============================================================

export default async function init() {
    const root = document.getElementById('instruments-module');
    if (!root) return;
    state.root = root;
    root.querySelector('#insSearch').value = state.q;
    root.querySelector('#insSearch').addEventListener('input', (e) => { state.q = e.target.value.trim().toLowerCase(); renderTable(); });
    root.querySelector('#insType').addEventListener('change', (e) => { state.type = e.target.value; renderTable(); });
    root.querySelector('#insInactiveToggle').addEventListener('click', () => { state.inactive = !state.inactive; load(); });
    root.querySelector('#insAdd').addEventListener('click', () => openNew());
    root.querySelector('#insTable').addEventListener('click', (e) => {
        const tr = e.target.closest('[data-id]');
        if (tr) openInstrument(Number(tr.dataset.id));
    });
    await load();
}

async function load() {
    const root = state.root;
    if (!root) return;
    try {
        const d = await api(`action=list${state.inactive ? '&inactive=1' : ''}`);
        Object.assign(state, { list: d.instruments || [], counts: d.counts, types: d.types, serviceKinds: d.serviceKinds, docKinds: d.docKinds, dueSoonDays: d.dueSoonDays, today: d.today });
    } catch (e) {
        logger.error('[Instruments] load', e);
        root.querySelector('#insTable').innerHTML = `<div class="ins-empty">Could not load: ${esc(e.message)}</div>`;
        return;
    }
    const typeSel = root.querySelector('#insType');
    typeSel.innerHTML = '<option value="">All types</option>' + Object.entries(state.types).map(([k, l]) => `<option value="${k}" ${k === state.type ? 'selected' : ''}>${esc(l)}</option>`).join('');
    const t = root.querySelector('#insInactiveToggle');
    t.classList.toggle('active', state.inactive);
    t.textContent = state.inactive ? `← Active (${state.counts.active})` : `🗄 Inactive (${state.counts.inactive})`;
    renderSummary();
    renderTable();
}

function renderSummary() {
    const box = state.root.querySelector('#insSummary');
    box.hidden = state.inactive;
    if (box.hidden) return;
    const n = (s) => state.list.filter(i => i.DueStatus === s).length;
    const overdue = n('overdue'), soon = n('due-soon'), ok = n('ok'), none = n('none');
    const tiles = [
        { icon: '🛠️', tint: 'tint-blue', label: 'Instruments', value: String(state.list.length), sub: Object.entries(state.types).map(([k, l]) => { const c = state.list.filter(i => i.Type === k).length; return c ? `${c} ${l.toLowerCase()}` : null; }).filter(Boolean).join(' · ') || 'None yet' },
        { icon: overdue ? '⚠️' : '✅', tint: overdue ? 'tint-red' : 'tint-green', label: 'Overdue', value: String(overdue), sub: overdue ? 'Service was due before today' : 'Nothing overdue' },
        { icon: '⏳', tint: soon ? 'tint-amber' : 'tint-green', label: `Due within ${state.dueSoonDays} days`, value: String(soon), sub: soon ? 'Time to book the technician' : 'Nothing coming up' },
        { icon: '📅', tint: 'tint-slate', label: 'Up to date', value: String(ok), sub: none ? `${none} without a schedule` : 'Every instrument has a schedule' },
    ];
    box.innerHTML = tiles.map(t => `<div class="ip-summary-card ins-tile">
        <span class="ip-icon-chip ${t.tint}">${t.icon}</span>
        <span class="ip-summary-text"><span class="ip-summary-label">${esc(t.label)}</span><span class="ip-summary-value">${esc(t.value)}</span><span class="ins-sub">${esc(t.sub)}</span></span></div>`).join('');
}

function renderTable() {
    const box = state.root?.querySelector('#insTable');
    if (!box) return;
    const rows = state.list.filter(i => (!state.type || i.Type === state.type)
        && (!state.q || [i.Name, i.Location, i.Maker, i.Model, i.SerialNo, i.Description].join(' ').toLowerCase().includes(state.q)));
    if (!rows.length) {
        box.innerHTML = `<div class="ins-empty">${state.list.length ? 'No instruments match.' : state.inactive ? 'No inactive instruments.' : 'No instruments yet — add the organ, the pianos and anything else the parish has with “+ Add instrument”.'}</div>`;
        return;
    }
    box.innerHTML = `<table class="data-table ins-table"><thead><tr><th>Instrument</th><th>Type</th><th>Location</th><th>Last service</th><th>Next due</th><th>Status</th><th class="ins-num">Documents</th></tr></thead><tbody>
        ${rows.map(i => `<tr data-id="${i.id}" class="ins-row is-${esc(i.DueStatus)}">
            <td><div class="ins-name"><span aria-hidden="true">${TYPE_ICON[i.Type] || '🎵'}</span> ${esc(i.Name)}</div><div class="ins-sub">${esc([[i.Maker, i.Model].filter(Boolean).join(' '), i.Year, i.SerialNo ? `S/N ${i.SerialNo}` : ''].filter(Boolean).join(' · '))}</div></td>
            <td>${esc(typeLabel(i.Type))}</td>
            <td>${esc(i.Location || '')}</td>
            <td>${i.LastService ? `<div class="ins-day">${esc(fmtDate(i.LastService))}</div><div class="ins-sub">${esc(state.serviceKinds[i.LastKind] || i.LastKind || '')}</div>` : '<span class="ins-sub">No service yet</span>'}</td>
            <td>${i.NextDue ? `<div class="ins-day ins-due-${esc(i.DueStatus)}">${esc(fmtDate(i.NextDue))}</div><div class="ins-sub">${esc(dueWords(i.NextDue))}</div>` : `<span class="ins-sub">${i.ServiceIntervalMonths ? `Every ${i.ServiceIntervalMonths} months — no service recorded` : 'No interval set'}</span>`}</td>
            <td>${pill(i.DueStatus)}</td>
            <td class="ins-num">${Number(i.DocumentCount) ? i.DocumentCount : '<span class="ins-sub">—</span>'}</td></tr>`).join('')}</tbody></table>`;
}

// ============================================================
// FENSTER
// ============================================================

function openModal(html, cls = '') {
    const el = document.createElement('div');
    el.className = `mm-modal ins-modal ${cls}`;
    el.innerHTML = html;
    document.body.appendChild(el);
    let closed = false;
    const close = () => { if (closed) return; closed = true; try { modalManager.close(el); } catch { /* schon zu */ } el.remove(); };
    modalManager.open(el, { closeOnBackdrop: false, closeOnEsc: true, onClose: close });
    return { el, close };
}

const head = (title, subtitle = '', extra = '') => `<div class="ins-hd"><div class="ins-hd-main"><div class="ins-title" data-title>${title}</div><div class="ins-sub" data-subtitle>${subtitle}</div></div>
    <div class="ins-hd-actions">${extra}<button type="button" class="ins-x" data-act="cancel" aria-label="Close" title="Close (Esc)">×</button></div></div>`;

/** Stammdaten-Felder (für das Anlegen und das Detailfenster). */
function masterFields(i) {
    const v = (k) => esc(i[k] ?? '');
    const f = (k, label, type = 'text', extra = '') => `<label class="ins-field"><span>${label}</span><input type="${type}" class="field-input" data-f="${k}" value="${v(k)}" autocomplete="off" ${extra}></label>`;
    return `<div class="ins-grid-2">
        <label class="ins-field ins-wide"><span>Name</span><input type="text" class="field-input" data-f="Name" value="${v('Name')}" placeholder="e.g. Main organ, Chapel piano" autocomplete="off" required></label>
        <label class="ins-field"><span>Type</span><select class="field-select" data-f="Type">${Object.entries(state.types).map(([k, l]) => `<option value="${k}" ${k === (i.Type || 'other') ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
        ${f('Location', 'Location', 'text', 'placeholder="e.g. Church – gallery, Chapel, Choir room"')}
        ${f('Maker', 'Maker', 'text', 'placeholder="e.g. Steinway & Sons"')}
        ${f('Model', 'Model')}
        ${f('Year', 'Year built', 'number', 'min="1000" max="2200" step="1"')}
        ${f('SerialNo', 'Serial number')}
        <label class="ins-field"><span>Service interval</span><span class="ins-unit"><input type="number" class="field-input" data-f="ServiceIntervalMonths" value="${v('ServiceIntervalMonths')}" min="1" max="240" step="1" placeholder="e.g. 6" autocomplete="off"><span>months</span></span><span class="ins-hint">Pianos: usually 6 · organs: 12. Sets the next due date when a service has none.</span></label>
        <label class="ins-check ins-field-check"><input type="checkbox" data-f="Active" ${i.Active == null || i.Active == 1 ? 'checked' : ''}> Active (in use)</label>
        <label class="ins-field ins-wide"><span>Description</span><textarea class="field-input" rows="3" data-f="Description" placeholder="Stops, size, condition, history…">${v('Description')}</textarea></label>
        <label class="ins-field ins-wide"><span>Notes</span><textarea class="field-input" rows="2" data-f="Notes" placeholder="Anything else: keys, access, who to call…">${v('Notes')}</textarea></label>
    </div>`;
}
function collectMaster(el) {
    const fields = {};
    el.querySelectorAll('[data-f]').forEach(x => { fields[x.dataset.f] = x.type === 'checkbox' ? (x.checked ? 1 : 0) : x.value.trim(); });
    return fields;
}

/** Neues Instrument: nur Stammdaten; danach öffnet sich das Detailfenster für Services und Dokumente. */
function openNew() {
    const { el, close } = openModal(`
        ${head('Add instrument', 'Service history and documents come next in the instrument window.')}
        ${masterFields({ Type: 'other', Active: 1 })}
        <div class="ins-foot"><span style="flex:1"></span><button type="button" class="btn btn-secondary" data-act="cancel">Cancel</button><button type="button" class="btn btn-primary" data-act="save">Create instrument</button></div>`, 'ins-small');
    setTimeout(() => el.querySelector('[data-f="Name"]')?.focus(), 50);
    el.addEventListener('click', async (e) => {
        const act = e.target.closest('[data-act]')?.dataset.act;
        if (act === 'cancel') close();
        if (act === 'save') {
            const fields = collectMaster(el);
            if (!fields.Name) { notify.warning('Please enter a name.'); return; }
            try {
                const res = await post({ action: 'save', id: 0, fields });
                close();
                notify.success(`${res.instrument.Name} added`);
                await load();
                openInstrument(res.id);
            } catch (err) { notify.error(err.message); }
        }
    });
}

/** Detailfenster: links Stammdaten, rechts Service-Historie, Dokumente, Kosten je Haushaltsjahr, Protokoll. */
async function openInstrument(id) {
    let d;
    try { d = await api(`action=get&id=${id}`); } catch (err) { notify.error(err.message); return; }
    const i = d.instrument;
    const sec = (title, extra = '') => `<div class="ins-sec-hd"><h4>${title}</h4>${extra}</div>`;
    const { el, close } = openModal(`
        ${head(esc(i.Name), esc(sub(i)), `<span data-pill>${pill(i.DueStatus)}</span>`)}
        <div class="ins-cols">
            <section class="ins-main">
                <section class="ins-sec">
                    ${sec('Instrument')}
                    <div data-master>${masterFields(i)}</div>
                    <div class="ins-foot ins-foot-tight"><span class="ins-sub" data-saved></span><span style="flex:1"></span><button type="button" class="btn btn-primary" data-act="save">Save</button></div>
                </section>
                <section class="ins-sec">
                    ${sec('Costs per fiscal year', '<span class="ins-sub">July – June</span>')}
                    <div data-costs></div>
                </section>
            </section>
            <aside class="ins-side">
                <section class="ins-sec">
                    ${sec('Service history', '<button type="button" class="btn btn-secondary btn-sm" data-act="addservice">+ Add service</button>')}
                    <div data-services></div>
                </section>
                <section class="ins-sec">
                    ${sec('Documents')}
                    <div data-docs></div>
                    <div class="ins-upload-row">
                        <input type="file" data-file hidden accept="${UPLOAD_ACCEPT}">
                        <select class="field-select" data-dockind>${Object.entries(state.docKinds).map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('')}</select>
                        <button type="button" class="btn btn-secondary btn-sm" data-act="upload">⬆ Upload</button>
                        <span class="ins-hint">PDF, Word, Excel, text or image, up to 20 MB</span>
                    </div>
                </section>
                <section class="ins-sec">
                    ${sec('Activity')}
                    <div class="ins-log" data-log></div>
                </section>
            </aside>
        </div>
        <div class="ins-foot">
            <button type="button" class="btn btn-danger" data-act="delete">Delete</button>
            <span class="ins-sub">${esc(i.created_at ? `Added ${fmtStamp(i.created_at)}${i.created_by ? ` by ${i.created_by}` : ''}` : '')}</span>
            <span style="flex:1"></span>
            <button type="button" class="btn btn-secondary" data-act="cancel">Close</button>
        </div>`, 'ins-detail');

    const drawHead = () => {
        el.querySelector('[data-title]').textContent = i.Name;
        el.querySelector('[data-subtitle]').textContent = sub(i) + (i.Active == 0 ? ' · inactive' : '');
        el.querySelector('[data-pill]').innerHTML = pill(i.DueStatus) + (i.NextDue ? ` <span class="ins-sub">next ${esc(fmtDate(i.NextDue))}</span>` : '');
    };
    const drawServices = (services) => {
        el.querySelector('[data-services]').innerHTML = services.length ? `<table class="data-table ins-table ins-services"><thead><tr><th>Date</th><th>What</th><th>By</th><th class="ins-num">Cost</th><th>Next due</th></tr></thead><tbody>
            ${services.map(s => `<tr data-service="${s.id}" class="ins-row" title="Edit">
                <td class="ins-day">${esc(fmtDate(s.Date))}</td>
                <td><div class="ins-name">${esc(state.serviceKinds[s.Kind] || s.Kind)}</div>${s.Description ? `<div class="ins-sub ins-clip">${esc(s.Description)}</div>` : ''}</td>
                <td>${esc(s.Vendor || '')}${s.Contact ? `<div class="ins-sub">${esc(s.Contact)}</div>` : ''}</td>
                <td class="ins-num">${s.Cost != null ? money(s.Cost) : '<span class="ins-sub">—</span>'}</td>
                <td>${s.NextDue ? esc(fmtDate(s.NextDue)) : '<span class="ins-sub">from interval</span>'}</td></tr>`).join('')}</tbody></table>`
            : '<div class="ins-muted">No service recorded yet. Add the last tuning or maintenance with “+ Add service” so the next due date can be computed.</div>';
    };
    const drawCosts = (costs, total) => {
        el.querySelector('[data-costs]').innerHTML = costs.length ? `<table class="data-table ins-table ins-costs"><tbody>
            ${costs.map(c => `<tr class="${c.year === d.currentYear ? 'is-current' : ''}"><td>${esc(c.year)}${c.year === d.currentYear ? ' <span class="ins-sub">current</span>' : ''}</td><td class="ins-num">${money(c.total)}</td></tr>`).join('')}</tbody>
            <tfoot><tr><th>All years</th><th class="ins-num">${money(total)}</th></tr></tfoot></table>`
            : '<div class="ins-muted">No costs recorded. Enter the cost with each service entry to see the total per fiscal year.</div>';
    };
    const drawDocs = (docs) => {
        el.querySelector('[data-docs]').innerHTML = docs.length ? docs.map(x => `<div class="ins-doc" data-doc="${x.id}">
            <div class="ins-doc-main"><a href="${API}?action=doc&id=${x.id}" target="_blank" rel="noopener" class="ins-doc-name" title="${esc(x.OrigName)}${x.Note ? ` — ${esc(x.Note)}` : ''}">${esc(x.OrigName)}</a>
                <div class="ins-sub"><span class="ins-doc-kind k-${esc(x.Kind)}">${esc(state.docKinds[x.Kind] || x.Kind)}</span> ${esc(fmtStamp(x.created_at))} · ${esc(fmtSize(x.Size))}</div></div>
            <a href="${API}?action=doc&id=${x.id}&download=1" class="ins-icon-btn" title="Download">⬇</a>
            <button type="button" class="ins-icon-btn" data-docdel="${x.id}" title="Remove">✕</button></div>`).join('')
            : '<div class="ins-muted">No documents yet. Upload the service contract, invoices, reports, manuals or photos here.</div>';
    };
    const drawLog = (log) => {
        const icon = { status: '🔖', service: '🛠️', document: '📄' };
        el.querySelector('[data-log]').innerHTML = log.length ? log.map(a => `<div class="ins-log-item"><span class="ins-log-ic" aria-hidden="true">${icon[a.Kind] || '•'}</span><div><div>${esc(a.Subject || '')}</div><div class="ins-sub">${esc(fmtStamp(a.created_at))}${a.created_by ? ` · ${esc(a.created_by)}` : ''}</div></div></div>`).join('')
            : '<div class="ins-muted">Nothing yet.</div>';
    };
    drawHead(); drawServices(d.services); drawCosts(d.costs, d.costTotal); drawDocs(d.documents); drawLog(d.activity);

    const reload = async () => {
        try { d = await api(`action=get&id=${id}`); } catch (err) { notify.error(err.message); return; }
        Object.assign(i, d.instrument);
        drawHead(); drawServices(d.services); drawCosts(d.costs, d.costTotal); drawDocs(d.documents); drawLog(d.activity);
        load();
    };

    el.addEventListener('change', async (e) => {
        if (e.target.matches('[data-file]')) {
            const f = e.target.files[0]; e.target.value = '';
            if (!f) return;
            const fd = new FormData();
            fd.append('action', 'upload'); fd.append('id', String(id)); fd.append('kind', el.querySelector('[data-dockind]').value); fd.append('file', f, f.name);
            try { await upload(fd); notify.success(`${f.name} uploaded`); await reload(); } catch (err) { notify.error(err.message); }
        }
    });
    el.addEventListener('click', async (e) => {
        const svc = e.target.closest('[data-service]');
        if (svc) { openService(id, d.services.find(s => String(s.id) === svc.dataset.service), i, reload); return; }
        const dd = e.target.closest('[data-docdel]');
        if (dd) {
            if (!(await confirm({ title: 'Remove document', message: 'Remove this file from the instrument?', danger: true, confirmText: 'Remove' }))) return;
            try { await post({ action: 'doc_delete', id, docId: Number(dd.dataset.docdel) }); await reload(); } catch (err) { notify.error(err.message); }
            return;
        }
        const act = e.target.closest('[data-act]')?.dataset.act;
        if (!act) return;
        if (act === 'cancel') close();
        if (act === 'upload') el.querySelector('[data-file]').click();
        if (act === 'addservice') openService(id, null, i, reload);
        if (act === 'save') {
            const fields = collectMaster(el.querySelector('[data-master]'));
            if (!fields.Name) { notify.warning('Please enter a name.'); return; }
            try {
                const res = await post({ action: 'save', id, fields });
                Object.assign(i, res.instrument);
                drawHead();
                el.querySelector('[data-saved]').textContent = 'Saved';
                setTimeout(() => { const s = el.querySelector('[data-saved]'); if (s) s.textContent = ''; }, 2500);
                load();
            } catch (err) { notify.error(err.message); }
        }
        if (act === 'delete') {
            const hasData = d.services.length || d.documents.length;
            const ok = await confirm({
                title: hasData ? 'Set instrument inactive' : 'Delete instrument',
                message: hasData ? `${i.Name} has service history or documents, so it is kept and set inactive. You find it under “Inactive”.` : `Delete ${i.Name}? It has no service history and no documents.`,
                danger: !hasData, confirmText: hasData ? 'Set inactive' : 'Delete',
            });
            if (!ok) return;
            try {
                const res = await post({ action: 'delete', id });
                close();
                notify.success(res.deleted ? 'Deleted' : `${i.Name} set inactive`);
                await load();
            } catch (err) { notify.error(err.message); }
        }
    });
}

/** Service-Eintrag anlegen/bearbeiten. NextDue leer = aus Datum + Intervall des Instruments. */
function openService(instrumentId, s, instrument, onDone) {
    const isNew = !s;
    s = s ? { ...s } : { Kind: instrument.Type === 'organ' ? 'maintenance' : 'tuning', Date: state.today };
    const v = (k) => esc(s[k] ?? '');
    const f = (k, label, type = 'text', extra = '') => `<label class="ins-field"><span>${label}</span><input type="${type}" class="field-input" data-s="${k}" value="${v(k)}" autocomplete="off" ${extra}></label>`;
    const interval = Number(instrument.ServiceIntervalMonths) || 0;
    const { el, close } = openModal(`
        ${head(isNew ? 'Add service' : esc(state.serviceKinds[s.Kind] || 'Service'), esc(instrument.Name))}
        <div class="ins-grid-2">
            ${f('Date', 'Date', 'text')}
            <label class="ins-field"><span>What was done</span><select class="field-select" data-s="Kind">${Object.entries(state.serviceKinds).map(([k, l]) => `<option value="${k}" ${k === s.Kind ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
            ${f('Vendor', 'Company / technician', 'text', 'placeholder="e.g. Schoenstein & Co."')}
            ${f('Contact', 'Contact', 'text', 'placeholder="Name, phone, email"')}
            <label class="ins-field"><span>Cost</span><span class="ins-amt"><span>$</span><input type="text" inputmode="decimal" class="field-input" data-s="Cost" value="${v('Cost')}" placeholder="0" autocomplete="off"></span></label>
            <label class="ins-field"><span>Next due</span><input type="text" class="field-input" data-s="NextDue" value="${v('NextDue')}" autocomplete="off"><span class="ins-hint">${interval ? `Leave empty to use the interval of ${interval} months.` : 'Leave empty if there is no next date. Set a service interval on the instrument to compute it.'}</span></label>
            <label class="ins-field ins-wide"><span>Description</span><textarea class="field-input" rows="3" data-s="Description" placeholder="What was found, what was done, what to watch…">${v('Description')}</textarea></label>
        </div>
        <div class="ins-foot">
            ${isNew ? '' : '<button type="button" class="btn btn-danger" data-act="delete">Delete</button>'}
            <span style="flex:1"></span>
            <button type="button" class="btn btn-secondary" data-act="cancel">Cancel</button>
            <button type="button" class="btn btn-primary" data-act="save">${isNew ? 'Add service' : 'Save'}</button>
        </div>`, 'ins-small');
    const dateCtl = attachUsDateInput(el.querySelector('[data-s="Date"]'), { initial: s.Date || '' });
    const dueCtl = attachUsDateInput(el.querySelector('[data-s="NextDue"]'), { initial: s.NextDue || '' });
    setTimeout(() => el.querySelector('[data-s="Kind"]')?.focus(), 50);
    el.addEventListener('click', async (e) => {
        const act = e.target.closest('[data-act]')?.dataset.act;
        if (act === 'cancel') close();
        if (act === 'save') {
            const service = {};
            el.querySelectorAll('[data-s]').forEach(x => { service[x.dataset.s] = x.value.trim(); });
            service.Date = dateCtl.getValue() || '';
            service.NextDue = dueCtl.getValue() || '';
            if (!service.Date) { notify.warning('Please enter the date of the service.'); return; }
            try {
                await post({ action: 'service_save', id: instrumentId, serviceId: s.id || 0, service });
                close();
                notify.success(isNew ? 'Service added' : 'Saved');
                await onDone?.();
            } catch (err) { notify.error(err.message); }
        }
        if (act === 'delete') {
            if (!(await confirm({ title: 'Delete service entry', message: 'Delete this entry from the service history?', danger: true, confirmText: 'Delete' }))) return;
            try { await post({ action: 'service_delete', id: instrumentId, serviceId: s.id }); close(); notify.success('Deleted'); await onDone?.(); } catch (err) { notify.error(err.message); }
        }
    });
}
