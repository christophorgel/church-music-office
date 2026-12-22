/**
 * modules/Settings/Trips/Trips.js — Trips: Fortbildungsreisen und Konferenzen (seit 10.11.2026).
 * Links die Reisen (kommend/laufend, vergangen), rechts die gewählte Reise: Kopf mit Summen,
 * Kostenliste mit Belegen und Erstattungsstand, Knopf „Create check request" → api/trips.php legt
 * einen Check-Request-Entwurf mit allen offenen eigenen Auslagen samt Belegen an und wir springen
 * nach Check Requests (sessionStorage crq-open-draft öffnet ihn dort).
 * init() ist idempotent (rendert aus state neu, Events nur einmal gebunden).
 */
import { $, escapeHtml } from '/src/core/utils.js';
import { notify } from '/src/core/notifications.js';
import { confirm } from '/src/core/confirmDialog.js';
import { logger } from '/src/core/logger.js';
import { bindEscapeClose } from '/src/components/modal-manager.js';
import { formatDay, parishToday } from '/src/core/parish-time.js';

const API = '/api/trips.php';
const MAX_BYTES = 8 * 1024 * 1024;
const state = { trips: [], categories: {}, paidBy: {}, budgetLines: [], currentId: 0, detail: null };
let bound = false;
let editTripId = 0;
let editExpId = 0;
let offTripEsc = null;
let offExpEsc = null;

const CLAIM = {
    open:      ['To claim', 'open'],
    draft:     ['In draft check request', 'draft'],
    returned:  ['Check request returned', 'returned'],
    submitted: ['Submitted', 'submitted'],
    approved:  ['Approved', 'approved'],
    finalized: ['Submitted (old form)', 'approved'],
    parish:    ['Paid by parish', 'parish'],
};

// ── Daten ──
async function getJson(url) {
    const r = await fetch(url, { credentials: 'same-origin' });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d?.error || `HTTP ${r.status}`);
    return d;
}
async function post(body) {
    const r = await fetch(API, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d?.error || `HTTP ${r.status}`);
    return d;
}
async function loadList() {
    const d = await getJson(`${API}?action=list`);
    state.trips = d.trips || [];
    state.categories = d.categories || {};
    state.paidBy = d.paidBy || {};
    state.budgetLines = d.budgetLines || [];
}
async function loadDetail() {
    if (!state.currentId) { state.detail = null; return; }
    try { state.detail = await getJson(`${API}?action=get&id=${state.currentId}`); }
    catch (e) { logger.warn('[Trips] detail', e); state.detail = null; state.currentId = 0; }
}

// ── Format ──
const money = (v) => `$${(Number(v) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
function day(iso, opts = { month: 'short', day: 'numeric', year: 'numeric' }) {
    return iso ? formatDay(iso, opts) : '';
}
function span(t) {
    if (!t.StartDate && !t.EndDate) return 'No dates yet';
    if (!t.EndDate || t.EndDate === t.StartDate) return day(t.StartDate || t.EndDate);
    const sameYear = String(t.StartDate).slice(0, 4) === String(t.EndDate).slice(0, 4);
    return `${day(t.StartDate, sameYear ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' })} – ${day(t.EndDate)}`;
}
const todayIso = () => parishToday();
const isPast = (t) => !!(t.EndDate || t.StartDate) && String(t.EndDate || t.StartDate) < todayIso();
const catLabel = (k) => state.categories[k] || k || '';
const claimBadge = (c) => {
    const [label, cls] = CLAIM[c?.status] || [c?.status || '', 'open'];
    return `<span class="trp-claim trp-claim--${cls}">${escapeHtml(label)}</span>`;
};
const lineLabel = (id) => {
    const l = state.budgetLines.find(x => String(x.id) === String(id));
    return l ? `${l.account ? l.account + ' · ' : ''}${l.area ? l.area + ' – ' : ''}${l.name}` : '';
};

// ── Liste links ──
function sideItem(t) {
    const tot = t.totals || {};
    return `<button type="button" class="trp-item${String(t.id) === String(state.currentId) ? ' is-active' : ''}" data-trip="${t.id}">
        <span class="trp-item-title">${escapeHtml(t.Title)}</span>
        <span class="trp-item-meta">${escapeHtml(span(t))}${t.Location ? ' · ' + escapeHtml(t.Location) : ''}</span>
        <span class="trp-item-meta">${money(tot.total)}${tot.open > 0 ? ` · <b class="trp-open">${money(tot.open)} to claim</b>` : ''}</span>
    </button>`;
}
function renderSidebar() {
    const up = state.trips.filter(t => !isPast(t)).sort((a, b) => String(a.StartDate || '9999').localeCompare(String(b.StartDate || '9999')));
    const past = state.trips.filter(isPast);
    $('#trpListUpcoming').innerHTML = up.length ? up.map(sideItem).join('') : '<div class="trp-side-empty">None</div>';
    $('#trpListPast').innerHTML = past.length ? past.map(sideItem).join('') : '<div class="trp-side-empty">None</div>';
}

// ── Detail rechts ──
function receiptChips(e, removable) {
    return (e.receipts || []).map(r => `<span class="trp-chip">
        <a href="${API}?action=receipt&id=${r.id}" target="_blank" rel="noopener" title="${escapeHtml(r.FileName)}">${(r.MimeType || '').startsWith('image/') ? '🖼️' : '📄'} ${escapeHtml(r.FileName)}</a>
        ${removable ? `<button type="button" class="trp-chip-x" data-del-receipt="${r.id}" title="Remove">×</button>` : ''}</span>`).join('');
}
function renderDetail() {
    const main = $('#trpMain');
    if (!main) return;
    const d = state.detail;
    if (!d) {
        main.innerHTML = state.trips.length
            ? '<div class="trp-empty">Choose a trip on the left.</div>'
            : `<div class="trp-empty"><p>No trips yet.</p><p>Create one for each conference, workshop or study trip. Add every cost with its receipt, then turn what you paid yourself into a check request with one click.</p></div>`;
        return;
    }
    const t = d.trip;
    const tot = t.totals || {};
    const budget = Number(t.Budget) || 0;
    const pct = budget > 0 ? Math.min(100, Math.round((tot.total / budget) * 100)) : 0;
    const over = budget > 0 && tot.total > budget;
    const openCount = d.expenses.filter(e => e.claim?.status === 'open').length;
    const rows = d.expenses.map(e => {
        const missing = e.PaidBy !== 'parish' && !(e.receipts || []).length;
        return `<tr data-exp="${e.id}">
            <td class="trp-nowrap">${escapeHtml(day(e.Datum, { month: 'short', day: 'numeric' }))}</td>
            <td>${escapeHtml(catLabel(e.Category))}</td>
            <td><div class="trp-vendor">${escapeHtml(e.Vendor || '')}</div>${e.Description ? `<div class="trp-desc">${escapeHtml(e.Description)}</div>` : ''}</td>
            <td class="trp-num">${money(e.Betrag)}</td>
            <td>${claimBadge(e.claim)}</td>
            <td class="trp-rec-cell" data-drop-exp="${e.id}"><div class="trp-rec-wrap">${receiptChips(e, false)}${missing ? '<span class="trp-missing" title="No receipt yet — drop a file here">⚠️ receipt missing</span>' : ''}</div></td>
        </tr>`;
    }).join('');
    main.innerHTML = `
        <div class="toolbar-card trp-head">
            <div class="trp-head-main">
                <h2 class="trp-title">${escapeHtml(t.Title)}</h2>
                <div class="trp-sub">${escapeHtml(span(t))}${t.Location ? ' · 📍 ' + escapeHtml(t.Location) : ''}${t.BudgetLineID ? ' · ' + escapeHtml(lineLabel(t.BudgetLineID)) : ''}</div>
                ${t.Purpose ? `<div class="trp-purpose">${escapeHtml(t.Purpose)}</div>` : ''}
            </div>
            <div class="trp-head-actions">
                <button type="button" class="btn btn-secondary" id="trpEditTrip">✏️ Edit trip</button>
            </div>
        </div>
        <div class="trp-stats">
            <div class="trp-stat"><span>Total cost</span><b>${money(tot.total)}</b>${budget > 0 ? `<div class="trp-bar${over ? ' is-over' : ''}"><i style="width:${pct}%"></i></div><small>${over ? 'Over' : 'Of'} budget ${money(budget)}</small>` : ''}</div>
            <div class="trp-stat"><span>Paid by the parish</span><b>${money(tot.parish)}</b></div>
            <div class="trp-stat"><span>Paid by me</span><b>${money(tot.mine)}</b></div>
            <div class="trp-stat"><span>Reimbursed (approved)</span><b>${money(tot.approved)}</b>${tot.pending > 0 ? `<small>${money(tot.pending)} in progress</small>` : ''}</div>
            <div class="trp-stat trp-stat--open"><span>Still to claim</span><b>${money(tot.open)}</b></div>
        </div>
        <div class="trp-card">
            <div class="trp-card-hd">
                <span class="trp-card-title">Expenses</span>
                <span class="trp-spacer"></span>
                <button type="button" class="btn btn-secondary" id="trpAddExp">+ Add expense</button>
                <button type="button" class="btn btn-primary" id="trpCreateCr" ${openCount ? '' : 'disabled'} title="${openCount ? 'Put all open expenses paid by you on a new check request' : 'Nothing to claim'}">💵 Create check request${openCount ? ` (${openCount} · ${money(tot.open)})` : ''}</button>
            </div>
            ${d.expenses.length ? `<table class="data-table trp-table">
                <thead><tr><th>Date</th><th>Category</th><th>Vendor</th><th class="trp-num">Amount</th><th>Reimbursement</th><th>Receipts</th></tr></thead>
                <tbody>${rows}</tbody>
                <tfoot><tr><td colspan="3">Total</td><td class="trp-num">${money(tot.total)}</td><td colspan="2"></td></tr></tfoot>
            </table>` : '<div class="trp-empty trp-empty--small">No expenses yet. Add the registration, flights, hotel, meals… — and drop the receipts on each line.</div>'}
        </div>
        ${t.Notes ? `<div class="trp-notes"><b>Notes:</b> ${escapeHtml(t.Notes)}</div>` : ''}`;
    // Belege per Drag & Drop direkt auf die Zeile
    main.querySelectorAll('tr[data-exp]').forEach(tr => {
        const id = Number(tr.dataset.exp);
        tr.addEventListener('dragover', (ev) => { ev.preventDefault(); tr.classList.add('is-drop'); });
        tr.addEventListener('dragleave', () => tr.classList.remove('is-drop'));
        tr.addEventListener('drop', async (ev) => {
            ev.preventDefault(); tr.classList.remove('is-drop');
            if (ev.dataTransfer?.files?.length) { await uploadFiles(id, ev.dataTransfer.files); await refresh(); }
        });
    });
}
function render() { renderSidebar(); renderDetail(); }
async function refresh() {
    try { await loadList(); await loadDetail(); } catch (e) { notify.error(e.message); }
    render();
}

// ── Reise-Dialog ──
function openTripModal(t) {
    editTripId = t?.id || 0;
    $('#trpTripModalTitle').textContent = t ? 'Edit trip' : 'New trip';
    $('#trpfTitle').value = t?.Title || '';
    $('#trpfLocation').value = t?.Location || '';
    $('#trpfStart').value = t?.StartDate || '';
    $('#trpfEnd').value = t?.EndDate || '';
    $('#trpfBudget').value = t?.Budget ? Number(t.Budget).toFixed(2) : '';
    $('#trpfPurpose').value = t?.Purpose || '';
    $('#trpfNotes').value = t?.Notes || '';
    const groups = {};
    state.budgetLines.forEach(l => { (groups[l.area || 'Other'] ||= []).push(l); });
    $('#trpfLine').innerHTML = '<option value="">— none —</option>' + Object.entries(groups).map(([a, ls]) =>
        `<optgroup label="${escapeHtml(a)}">${ls.map(l => `<option value="${l.id}"${String(t?.BudgetLineID || '') === String(l.id) ? ' selected' : ''}>${escapeHtml((l.account ? l.account + ' · ' : '') + l.name)}</option>`).join('')}</optgroup>`).join('');
    $('#trpfDelete').hidden = !t;
    const m = $('#trpTripModal');
    m.hidden = false;
    offTripEsc?.(); offTripEsc = bindEscapeClose(m, closeTripModal);
    setTimeout(() => $('#trpfTitle').focus(), 30);
}
function closeTripModal() { offTripEsc?.(); offTripEsc = null; $('#trpTripModal').hidden = true; }
async function saveTrip() {
    const fields = {
        Title: $('#trpfTitle').value, Location: $('#trpfLocation').value, StartDate: $('#trpfStart').value, EndDate: $('#trpfEnd').value,
        Budget: $('#trpfBudget').value, BudgetLineID: $('#trpfLine').value, Purpose: $('#trpfPurpose').value, Notes: $('#trpfNotes').value,
    };
    if (!fields.Title.trim()) { notify.error('Please give the trip a title.'); return; }
    try {
        const r = await post({ action: 'save_trip', id: editTripId || undefined, fields });
        state.currentId = r.id;
        closeTripModal();
        await refresh();
        notify.success('Trip saved.');
    } catch (e) { notify.error(e.message); }
}
async function deleteTrip() {
    const t = state.detail?.trip;
    if (!t) return;
    const ok = await confirm({ title: 'Delete trip?', message: `“${t.Title}” and all its expenses and receipts will be deleted. Check requests already created stay as they are.`, confirmText: 'Delete', danger: true });
    if (!ok) return;
    try { await post({ action: 'delete_trip', id: t.id }); state.currentId = 0; closeTripModal(); await refresh(); notify.success('Trip deleted.'); }
    catch (e) { notify.error(e.message); }
}

// ── Ausgaben-Dialog ──
const expById = (id) => state.detail?.expenses.find(e => String(e.id) === String(id));
function fillSelect(sel, map, value) {
    sel.innerHTML = Object.entries(map).map(([k, l]) => `<option value="${k}"${k === value ? ' selected' : ''}>${escapeHtml(l)}</option>`).join('');
}
function openExpModal(e) {
    editExpId = e?.id || 0;
    const t = state.detail?.trip;
    $('#trpExpModalTitle').textContent = e ? 'Edit expense' : 'New expense';
    $('#trpeDate').value = e?.Datum || (t?.StartDate && t.StartDate <= todayIso() ? t.StartDate : todayIso());
    $('#trpeAmount').value = e?.Betrag ? Number(e.Betrag).toFixed(2) : '';
    fillSelect($('#trpeCategory'), state.categories, e?.Category || 'registration');
    fillSelect($('#trpePaidBy'), state.paidBy, e?.PaidBy || 'me');
    $('#trpeVendor').value = e?.Vendor || '';
    $('#trpeDesc').value = e?.Description || '';
    const locked = e && !['open', 'parish', 'draft', 'returned'].includes(e.claim?.status);
    ['#trpeDate', '#trpeAmount', '#trpeCategory', '#trpePaidBy', '#trpeVendor', '#trpeDesc'].forEach(s => { $(s).disabled = !!locked; });
    $('#trpeSave').hidden = !!locked;
    $('#trpeSaveNew').hidden = !!e;
    $('#trpeDelete').hidden = !e || !['open', 'parish'].includes(e.claim?.status);
    $('#trpeLocked').hidden = !(e && e.claim?.draftId);
    $('#trpeLocked').innerHTML = e?.claim?.draftId
        ? `This expense is on the check request “${escapeHtml(e.claim.title || '')}” (${escapeHtml((CLAIM[e.claim.status] || [e.claim.status])[0])}).${locked ? ' It can no longer be changed here.' : ' Changes here do not update that check request — edit the amount there as well.'}`
        : '';
    renderExpReceipts(e);
    const m = $('#trpExpModal');
    m.hidden = false;
    offExpEsc?.(); offExpEsc = bindEscapeClose(m, closeExpModal);
    setTimeout(() => (e ? $('#trpeVendor') : $('#trpeAmount')).focus(), 30);
}
function renderExpReceipts(e) {
    $('#trpeReceiptsBox').hidden = !e;
    if (e) $('#trpeReceipts').innerHTML = receiptChips(e, true) || '<span class="trp-note">No receipt yet.</span>';
}
function closeExpModal() { offExpEsc?.(); offExpEsc = null; $('#trpExpModal').hidden = true; }
async function saveExp(addAnother) {
    const fields = {
        Datum: $('#trpeDate').value, Betrag: $('#trpeAmount').value, Category: $('#trpeCategory').value,
        PaidBy: $('#trpePaidBy').value, Vendor: $('#trpeVendor').value, Description: $('#trpeDesc').value,
    };
    if (!fields.Datum || !fields.Betrag.trim() || !fields.Vendor.trim()) { notify.error('Date, amount and vendor are required.'); return; }
    try {
        const r = await post({ action: 'save_expense', id: editExpId || undefined, tripId: state.currentId, fields });
        await refresh();
        if (addAnother) { openExpModal(null); $('#trpeDate').value = fields.Datum; notify.success('Saved — next expense.'); return; }
        if (!editExpId) { openExpModal(expById(r.id)); notify.success('Saved — now add the receipt.'); return; }
        closeExpModal();
        notify.success('Expense saved.');
    } catch (e) { notify.error(e.message); }
}
async function deleteExp() {
    const e = expById(editExpId);
    if (!e) return;
    const ok = await confirm({ title: 'Delete expense?', message: `${e.Vendor || 'This expense'} (${money(e.Betrag)}) and its receipts will be deleted.`, confirmText: 'Delete', danger: true });
    if (!ok) return;
    try { await post({ action: 'delete_expense', id: e.id }); closeExpModal(); await refresh(); }
    catch (err) { notify.error(err.message); }
}

// ── Belege ──
async function uploadFiles(expenseId, files) {
    let n = 0;
    for (const f of Array.from(files || [])) {
        if (f.size > MAX_BYTES) { notify.error(`${f.name}: larger than 8 MB.`); continue; }
        if (!/^application\/pdf$|^image\//.test(f.type) && !/\.(pdf|jpe?g|png|webp|gif)$/i.test(f.name)) { notify.error(`${f.name}: only PDF or images.`); continue; }
        const fd = new FormData();
        fd.append('action', 'upload');
        fd.append('expenseId', String(expenseId));
        fd.append('file', f);
        try {
            const r = await fetch(API, { method: 'POST', credentials: 'same-origin', body: fd });
            const d = await r.json().catch(() => ({}));
            if (!r.ok) throw new Error(d?.error || `HTTP ${r.status}`);
            n++;
        } catch (e) { notify.error(`${f.name}: ${e.message}`); }
    }
    if (n) notify.success(n === 1 ? 'Receipt added.' : `${n} receipts added.`);
    return n;
}
async function uploadIntoModal(files) {
    if (!editExpId) return;
    if (await uploadFiles(editExpId, files)) { await refresh(); renderExpReceipts(expById(editExpId)); }
}

// ── Check Request ──
async function createCheckRequest() {
    const d = state.detail;
    if (!d) return;
    const open = d.expenses.filter(e => e.claim?.status === 'open');
    if (!open.length) return;
    const missing = open.filter(e => !(e.receipts || []).length).length;
    const total = open.reduce((s, e) => s + (Number(e.Betrag) || 0), 0);
    const msg = `${open.length} expense${open.length === 1 ? '' : 's'} paid by you (${money(total)}) go on a new check request draft, with their receipts.`
        + (open.length > 8 ? ' More than 8 items don’t fit on the form, so they are combined per category.' : '')
        + (missing ? `\n\n⚠️ ${missing} of them have no receipt yet.` : '')
        + '\n\nYou can review it in Check Requests and submit it from there.';
    const ok = await confirm({ title: 'Create check request?', message: msg, confirmText: 'Create' });
    if (!ok) return;
    try {
        const r = await post({ action: 'create_check_request', tripId: d.trip.id });
        notify.success(`Check request created (${r.items} item${r.items === 1 ? '' : 's'}, ${r.receipts} receipt${r.receipts === 1 ? '' : 's'}).`);
        try { sessionStorage.setItem('crq-open-draft', String(r.draftId)); } catch { /* privat */ }
        location.hash = '#/CheckRequests';
    } catch (e) { notify.error(e.message); }
}

// ── Events ──
function bindOnce() {
    if (bound) return;
    bound = true;
    const root = $('#trips-module');
    root.addEventListener('click', async (ev) => {
        const t = ev.target;
        const item = t.closest('[data-trip]');
        if (item) { state.currentId = Number(item.dataset.trip); await loadDetail(); render(); return; }
        if (t.closest('#trpNewBtn')) { openTripModal(null); return; }
        if (t.closest('#trpEditTrip')) { openTripModal(state.detail?.trip); return; }
        if (t.closest('#trpAddExp')) { openExpModal(null); return; }
        if (t.closest('#trpCreateCr')) { createCheckRequest(); return; }
        const close = t.closest('[data-close]');
        if (close) { close.dataset.close === 'trip' ? closeTripModal() : closeExpModal(); return; }
        if (t.closest('#trpfSave')) { saveTrip(); return; }
        if (t.closest('#trpfDelete')) { deleteTrip(); return; }
        if (t.closest('#trpeSave')) { saveExp(false); return; }
        if (t.closest('#trpeSaveNew')) { saveExp(true); return; }
        if (t.closest('#trpeDelete')) { deleteExp(); return; }
        if (t.closest('#trpeUploadBtn')) { $('#trpeFile').click(); return; }
        const delRec = t.closest('[data-del-receipt]');
        if (delRec) {
            try { await post({ action: 'delete_receipt', id: Number(delRec.dataset.delReceipt) }); await refresh(); renderExpReceipts(expById(editExpId)); }
            catch (e) { notify.error(e.message); }
            return;
        }
        if (t.closest('a')) return;   // Beleg öffnen
        const row = t.closest('tr[data-exp]');
        if (row) openExpModal(expById(row.dataset.exp));
    });
    root.addEventListener('mousedown', (ev) => {   // Klick auf den Hintergrund schließt
        if (ev.target.id === 'trpTripModal') closeTripModal();
        if (ev.target.id === 'trpExpModal') closeExpModal();
    });
    $('#trpeFile').addEventListener('change', async (ev) => { await uploadIntoModal(ev.target.files); ev.target.value = ''; });
    const drop = $('#trpeDrop');
    drop.addEventListener('dragover', (ev) => { ev.preventDefault(); drop.classList.add('is-drop'); });
    drop.addEventListener('dragleave', () => drop.classList.remove('is-drop'));
    drop.addEventListener('drop', (ev) => { ev.preventDefault(); drop.classList.remove('is-drop'); uploadIntoModal(ev.dataTransfer?.files); });
    root.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' && !ev.shiftKey && ev.target.closest('#trpExpModal input')) { ev.preventDefault(); saveExp(false); }
    });
}

export default async function init() {
    if (!$('#trips-module')) return;
    bound = false;   // neues DOM nach Tab-Wechsel
    bindOnce();
    try { await loadList(); } catch (e) { notify.error(e.message); }
    if (!state.currentId || !state.trips.some(t => String(t.id) === String(state.currentId))) {
        const up = state.trips.filter(t => !isPast(t)).sort((a, b) => String(a.StartDate || '9999').localeCompare(String(b.StartDate || '9999')));
        state.currentId = (up[0] || state.trips[0])?.id || 0;
    }
    await loadDetail();
    render();
}

export function cleanup() {
    offTripEsc?.(); offExpEsc?.();
    offTripEsc = offExpEsc = null;
}
