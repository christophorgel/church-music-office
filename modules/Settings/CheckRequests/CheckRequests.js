/**
 * /modules/Settings/CheckRequests/CheckRequests.js — Check Requests (eigener Menüpunkt seit 30.09.2026).
 *
 * Jeder Benutzer legt eigene Entwürfe an: Kopf (Empfänger per Suchfeld, vorbelegt mit sich selbst;
 * Date needed; Reason), Positionen (Datum, Händler/Empfänger, wofür, Betrag, Belege) — höchstens
 * CR_ITEM_ROWS, jede Position ist eine Zeile unter „Office use only". Ablauf wie Timesheets:
 *   Entwurf → Submit → der Music Director genehmigt mit seiner Unterschrift (UserSignatures) oder gibt
 *   mit Notiz zurück. Der Music Director ist sein eigener Supervisor („Approve & sign" im Entwurf).
 * Nach der Genehmigung: PDF (Formular mit Unterschrift + Belege) drucken bzw. herunterladen;
 * digitale Weiterleitung an Finance ist vorgesehen (Platzhalter).
 * Budget (seit 30.09.2026): der Genehmiger wählt je Position die Budget-Unterkategorie (BudgetLines);
 * ACCT # und Class Code kommen von dort aufs Formular, genehmigen bucht ins Budget.
 *
 * Daten: ReimbursementDrafts/-DraftItems/-Receipts (Namen historisch) über db-proxy — Sichtbarkeit und
 * Schreibrechte regelt api/check-request-lib.php; Status/Unterschrift nur über api/check-requests.php.
 * Alte, vor dem 29.09.2026 eingereichte Reimbursements (Status 'finalized', ohne CheckData) stehen in
 * der Historie und bekommen ihr altes Formular (modules/Budget/ReimbursementForm.js).
 * Gruppenleiter (24.10.2026): wer eine Gruppe leitet (ChoirStaff director, z. B. die Ensembles), sieht unter
 * „Ensemble players" die AP-Check-Requests seiner Musiker (Timesheets Kind check_request) und gibt sie mit
 * „Request check" an den Music Director weiter; genehmigt wird in Timesheets (api/check-requests.php group_…).
 * Vorher: modules/Budget/ReimbursementDrafts.js (Hub im Budget-Tab) — Editor-Teile stammen von dort.
 */

import { modalManager, bindEscapeClose } from '/src/components/modal-manager.js';
import { notify } from '/src/core/notifications.js';
import { $, $$, escapeHtml, formatMoney } from '/src/core/utils.js';
import { formatDay, parishToday, formatInstant, instantDay } from '/src/core/parish-time.js';
import { logger } from '/src/core/logger.js';
import { dataService } from '/src/core/data-service.js';
import { confirm as confirmDialog } from '/src/core/confirmDialog.js';
import { authService } from '/src/core/auth-service.js';
import { SearchableSelect } from '/src/components/SearchableSelect.js';
import { SignaturePad } from '/src/components/SignaturePad.js';
import { attachSignatureUpload } from '/src/components/signature-image.js';
import { attachUsDateInput, parseUsDate, formatUsDate } from '/src/core/us-datetime.js';
import { loadFullUser } from '/modale/UserEditForm.js';
import { buildReimbursementPdfBytes } from '/modules/Budget/ReimbursementForm.js';
import { apiJson, insertedId, loadScriptOnce, roundMoney, ensureJsPDF } from '/modules/Budget/budget-shared.js';
import {
    APPROVAL_LIMIT, CR_ITEM_ROWS, CR_DELIVERY, shortDate, addDaysISO, splitAddress,
    drawCheckRequestPage
} from '/modules/Budget/CheckRequest.js';

// ============================================================
// STATE (überlebt Tab-Wechsel — init() rendert immer aus dem State neu)
// ============================================================
let users = [];               // Empfängerliste (Staff)
let payeeSelect = null;       // SearchableSelect am Empfänger-Feld
let approver = false;         // darf genehmigen (Music Director/Admin)
let budgetLines = [];         // nur für den Genehmiger: Budget-Unterkategorien (BudgetLines) …
let budgetAreas = [];         // … ihre Kategorien (BudgetAreas)
let budgetAccounts = [];      // … und der Kontenplan (BudgetAccounts) für ACCT # auf dem Formular
let allRequests = [];         // alle sichtbaren Anträge (Server filtert)
let drafts = [];              // eigene offene (draft/returned)
let toApprove = [];           // eingereicht, wartet auf Genehmigung (nur Genehmiger)
let history = [];             // eingereicht/genehmigt/alt
// History kurz halten (15.12.2026): nur die 4 neuesten, „Show all“ oder Suche über alles
const HIST_SHORT = 4;
let histAll = false, histQuery = '';
let draftItems = [];
let receipts = [];
let currentDraftId = null;    // im Editor (eigener offener Antrag)
let currentArchiveId = null;  // in der Leseansicht
let groupSheets = [];         // Gruppenleiter: AP-Zettel der Musiker seiner Gruppen
let currentGroupId = null;    // geöffneter Zettel daraus

// Ausstehende Speichervorgaenge: je Position ein eigener Timer
const pendingItemSaves = new Map();   // itemId → { timer, row }
const inflightSaves = new Set();      // laufende Save-Promises
let metaSaveTimer = null;
let metaDirty = false;

let creatingDraft = false;            // Doppelklick-Schutz „New"
let addingRow = false;                // Doppelklick-Schutz „+ Add Item"
let busy = false;                     // Doppelklick-Schutz Ablauf-Buttons

const MAX_RECEIPT_BYTES = 8 * 1024 * 1024;   // Server-Upload-Limit (api/reimbursement-receipts.php)
const PDF_LIB_URL = 'https://cdnjs.cloudflare.com/ajax/libs/pdf-lib/1.17.1/pdf-lib.min.js';
const EDITABLE = ['draft', 'returned'];
const STATUS_TEXT = { draft: 'Draft', returned: 'Returned', submitted: 'Waiting for approval', approved: 'Approved', finalized: 'Submitted (old form)' };

const meId = () => String(authService.getUser?.()?.id || '');
const isMine = (d) => String(d?.OwnerID || '') === meId();
const statusOf = (d) => String(d?.Status || 'draft');
const statusBadge = (d) => `<span class="crq-status crq-status--${escapeHtml(statusOf(d))}">${escapeHtml(STATUS_TEXT[statusOf(d)] || statusOf(d))}</span>`;
const byId = (id) => allRequests.find(x => String(x.id) === String(id));

// ============================================================
// INIT
// ============================================================

export default async function init() {
    if (!$('#check-requests-module')) return;
    // Tabellen ohne ShareLink in der Sitzung (ältere Sitzungen): Proxy-Link eintragen, sonst lädt dataService nichts
    ['ReimbursementDrafts', 'ReimbursementDraftItems', 'ReimbursementReceipts'].forEach(t => {
        if (dataService.shareLinks && !dataService.shareLinks[t]) dataService.shareLinks[t] = `/api/db-proxy.php?table=${encodeURIComponent(t)}`;
    });
    setupEventListeners();
    try {
        const me = await apiJson('/api/check-requests.php?action=me');
        approver = !!me.approver;
    } catch (e) { logger.warn('[CheckRequests] me', e); }
    const [u] = await Promise.all([
        dataService.load('Benutzer').catch(() => []),
    ]);
    users = (u || []).map(x => (x.fields ? { id: x.id, ...x.fields } : x));
    if (approver) await loadBudget();
    await Promise.all([loadDrafts(), loadGroupSheets()]);
    if (currentGroupId && !groupSheets.some(s => String(s.id) === String(currentGroupId))) currentGroupId = null;
    // Zuletzt geöffneten Antrag behalten (Tab-Wechsel), sonst: offener Entwurf, sonst erster zum Genehmigen
    if (currentDraftId && !drafts.some(d => String(d.id) === String(currentDraftId))) currentDraftId = null;
    // Aus Trips angelegter Antrag (api/trips.php create_check_request): direkt öffnen
    try {
        const want = sessionStorage.getItem('crq-open-draft');
        if (want) {
            sessionStorage.removeItem('crq-open-draft');
            if (drafts.some(d => String(d.id) === String(want))) { currentDraftId = want; currentArchiveId = null; currentGroupId = null; }
        }
    } catch { /* sessionStorage gesperrt */ }
    if (currentArchiveId && !byId(currentArchiveId)) currentArchiveId = null;
    if (!currentDraftId && !currentArchiveId && !currentGroupId) {
        if (drafts.length) currentDraftId = [...drafts].sort(byRecent)[0].id;
        else if (toApprove.length) currentArchiveId = String(toApprove[0].id);
        else if (groupSheets.some(s => s.Status === 'draft')) currentGroupId = String(groupSheets.find(s => s.Status === 'draft').id);
    }
    renderAll();
}

export function cleanup() {
    try { closeFxPopover(); } catch { /* noop */ }
    try { payeeSelect?.destroy(); } catch { /* schon weg */ }
    payeeSelect = null;
    flushPendingSaves();   // Fehler meldet saveItemFields selbst
}

/** Budget-Unterkategorien, Kategorien und Konten (nur Genehmiger — die Tabellen sind Budget-Pflege). */
async function loadBudget() {
    const flat = (x) => (x.fields ? { id: x.id, ...x.fields } : x);
    ['BudgetLines', 'BudgetAreas', 'BudgetAccounts'].forEach(t => {
        if (dataService.shareLinks && !dataService.shareLinks[t]) dataService.shareLinks[t] = `/api/db-proxy.php?table=${t}`;
    });
    try {
        const [l, a, c] = await Promise.all(['BudgetLines', 'BudgetAreas', 'BudgetAccounts'].map(t => dataService.load(t)));
        budgetLines = (l || []).map(flat);
        budgetAreas = (a || []).map(flat).filter(x => Number(x.Active ?? 1) !== 0).sort((x, y) => (Number(x.sequence) || 0) - (Number(y.sequence) || 0));
        budgetAccounts = (c || []).map(flat);
    } catch (e) { logger.warn('[CheckRequests] budget', e); }
}
const lineById = (id) => budgetLines.find(l => String(l.id) === String(id));

/** Auswahl der Budget-Unterkategorie (nach Kategorie gruppiert, ohne Kontonummern). */
function budgetSelect(itemId, selected) {
    const active = budgetLines.filter(l => Number(l.Active ?? 1) !== 0);
    const groups = budgetAreas.map(a => [a.name, active.filter(l => String(l.AreaID) === String(a.id))]).filter(([, ls]) => ls.length);
    const cur = lineById(selected);
    return `<select class="field-select crq-budget" data-budget-item="${escapeHtml(String(itemId))}" aria-label="Budget">
        <option value="">Choose budget…</option>
        ${cur && Number(cur.Active ?? 1) === 0 ? `<option value="${escapeHtml(String(cur.id))}" selected>${escapeHtml(cur.Name)} (removed)</option>` : ''}
        ${groups.map(([name, ls]) => `<optgroup label="${escapeHtml(name)}">${ls.sort((x, y) => (Number(x.Sort) || 0) - (Number(y.Sort) || 0) || String(x.Name).localeCompare(String(y.Name), undefined, { numeric: true }))
            .map(l => `<option value="${escapeHtml(String(l.id))}"${String(l.id) === String(selected ?? '') ? ' selected' : ''}>${escapeHtml(l.Name)}</option>`).join('')}</optgroup>`).join('')}
    </select>`;
}

/** Neuester Stand zuerst (modified_at, sonst created_at, sonst hoechste ID). */
function byRecent(a, b) {
    const am = String(a.modified_at || a.created_at || '');
    const bm = String(b.modified_at || b.created_at || '');
    return bm.localeCompare(am) || (Number(b.id) - Number(a.id));
}

function renderAll() {
    renderSidebar();
    renderGroupSidebar();
    if (currentGroupId) renderGroupView();
    else if (currentArchiveId) { renderArchiveView(); setHubMode('archive'); }
    else { loadCurrentIntoEditor(); }
}

// ============================================================
// LOAD
// ============================================================

async function loadDrafts() {
    try {
        const [d, di, r] = await Promise.all([
            dataService.load('ReimbursementDrafts', true),
            dataService.load('ReimbursementDraftItems', true),
            dataService.load('ReimbursementReceipts', true),
        ]);
        allRequests = (d || []).map(x => (x.fields ? { id: x.id, ...x.fields } : x));
        drafts = allRequests.filter(x => isMine(x) && EDITABLE.includes(statusOf(x)));
        toApprove = approver ? allRequests.filter(x => statusOf(x) === 'submitted') : [];
        history = allRequests.filter(x => !drafts.includes(x) && !toApprove.includes(x) && !EDITABLE.includes(statusOf(x)));
        draftItems = [...(di || [])].map(x => (x.fields ? { id: x.id, ...x.fields } : x));
        receipts = [...(r || [])].map(x => (x.fields ? { id: x.id, ...x.fields } : x));
    } catch (err) {
        logger.error('[CheckRequests] load failed:', err);
        allRequests = []; drafts = []; toApprove = []; history = []; draftItems = []; receipts = [];
    }
}

function getItemsForDraft(draftId) {
    return draftItems.filter(it => String(it.DraftID) === String(draftId)).sort((a, b) => (Number(a.id) || 0) - (Number(b.id) || 0));
}
function getReceiptsForItem(itemId) {
    return receipts.filter(r => String(r.DraftItemID) === String(itemId));
}
function getReceiptsForDraft(draftId) {
    const itemIds = getItemsForDraft(draftId).map(it => String(it.id));
    return receipts.filter(r => itemIds.includes(String(r.DraftItemID)));
}
function getDraftTotal(draftId) {
    return getItemsForDraft(draftId).reduce((sum, it) => sum + (parseFloat(it.Betrag) || 0), 0);
}
function personName(id) {
    const u = users.find(x => String(x.BenutzerID || x.id) === String(id));
    return u ? `${u.Vorname || ''} ${u.Nachname || ''}`.trim() : '';
}

// ============================================================
// SIDEBAR: Meine Entwürfe · Zu genehmigen · Historie
// ============================================================

function sidebarItem(d, { active, kind }) {
    // History kompakt (15.12.2026): Titel, darunter Betrag · Datum (· Person); Status nur, wenn nicht genehmigt
    if (kind === 'history') {
        const st = statusOf(d);
        const who = !isMine(d) ? ` · ${escapeHtml(personName(d.OwnerID) || 'Unknown')}` : '';
        const day = formatStamp(d.ApprovedAt || d.SubmittedAt || d.FinalizedAt).replace(/,\s*\d{1,2}:\d{2}.*$/, '') || '—';
        return `
        <div class="reimb-sidebar-item crq-hist-item ${active ? 'is-active' : ''}" data-archive-id="${escapeHtml(String(d.id))}">
            <div class="reimb-sidebar-title">${escapeHtml(d.Title || 'Untitled')}</div>
            <div class="reimb-sidebar-meta"><span>${formatMoney(getDraftTotal(d.id))}</span><span>${escapeHtml(day)}${who}</span></div>
            ${st !== 'approved' ? statusBadge(d) : ''}
        </div>`;
    }
    const items = getItemsForDraft(d.id);
    const recs = getReceiptsForDraft(d.id);
    const owner = !isMine(d) ? `<div class="crq-owner">${escapeHtml(personName(d.OwnerID) || 'Unknown')}</div>` : '';
    const when = kind === 'history' ? `<div class="reimb-archive-date">${escapeHtml(formatStamp(d.ApprovedAt || d.SubmittedAt || d.FinalizedAt) || '—')}</div>` : '';
    return `
        <div class="reimb-sidebar-item ${active ? 'is-active' : ''}" data-${kind === 'draft' ? 'draft' : 'archive'}-id="${escapeHtml(String(d.id))}">
            <div class="reimb-sidebar-title">${escapeHtml(d.Title || 'Untitled')}</div>
            ${owner}
            <div class="reimb-sidebar-meta">
                <span>${formatMoney(getDraftTotal(d.id))}</span>
                <span>${items.length} item${items.length === 1 ? '' : 's'}</span>
                ${kind === 'draft' ? `<span>${recs.length} receipt${recs.length === 1 ? '' : 's'}</span>` : ''}
            </div>
            ${kind !== 'draft' || statusOf(d) === 'returned' ? statusBadge(d) : ''}
            ${when}
        </div>`;
}

function renderSidebar() {
    const list = $('#reimbHubSidebarList');
    if (list) {
        list.innerHTML = drafts.length
            ? [...drafts].sort(byRecent).map(d => sidebarItem(d, { active: currentArchiveId === null && String(d.id) === String(currentDraftId), kind: 'draft' })).join('')
            : '<div class="reimb-sidebar-empty">No open drafts</div>';
    }
    const block = $('#crqApproveBlock');
    if (block) block.hidden = !approver;
    const ap = $('#crqApproveList');
    if (ap) {
        ap.innerHTML = toApprove.length
            ? [...toApprove].sort((a, b) => String(a.SubmittedAt || '').localeCompare(String(b.SubmittedAt || ''))).map(d => sidebarItem(d, { active: String(d.id) === String(currentArchiveId), kind: 'approve' })).join('')
            : '<div class="reimb-sidebar-empty">Nothing waiting</div>';
    }
    const hist = $('#reimbHubArchiveList');
    if (hist) {
        const sorted = [...history].sort((a, b) => String(b.ApprovedAt || b.SubmittedAt || b.FinalizedAt || '').localeCompare(String(a.ApprovedAt || a.SubmittedAt || a.FinalizedAt || '')));
        const q = histQuery.trim().toLowerCase();
        const hay = (d) => [d.Title, personName(d.OwnerID), formatMoney(getDraftTotal(d.id)), formatStamp(d.ApprovedAt || d.SubmittedAt || d.FinalizedAt), STATUS_TEXT[statusOf(d)], d.Notes]
            .map(v => String(v || '').toLowerCase()).join(' ');
        const found = q ? sorted.filter(d => q.split(/\s+/).every(w => hay(d).includes(w))) : sorted;
        let shown = q || histAll ? found : found.slice(0, HIST_SHORT);
        // offener Eintrag weiter unten bleibt sichtbar
        const act = found.find(d => String(d.id) === String(currentArchiveId));
        if (act && !shown.includes(act)) shown = [...shown, act];
        const more = !q && found.length > HIST_SHORT
            ? `<button type="button" class="crq-hist-more" data-hist-toggle>${histAll ? 'Show less' : `Show all (${found.length})`}</button>` : '';
        hist.innerHTML = shown.length
            ? shown.map(d => sidebarItem(d, { active: String(d.id) === String(currentArchiveId), kind: 'history' })).join('') + more
            : `<div class="reimb-sidebar-empty">${q ? 'No match' : 'Nothing yet'}</div>`;
        const sb = $('#crqHistSearch');
        if (sb) sb.hidden = sorted.length <= HIST_SHORT && !q;
    }
}

async function onSidebarClick(e) {
    if (e.target.closest('[data-hist-toggle]')) { histAll = !histAll; renderSidebar(); return; }
    const item = e.target.closest('.reimb-sidebar-item');
    if (!item) return;
    if (!(await flushPendingSaves())) return;   // Speicherfehler: auf dem Entwurf bleiben (gemeldet)
    currentGroupId = item.dataset.groupId || null;
    if (currentGroupId) {
        await loadGroupSheets();
        renderAll();
        return;
    }
    if (item.dataset.draftId) {
        currentDraftId = item.dataset.draftId;
        currentArchiveId = null;
    } else {
        currentArchiveId = item.dataset.archiveId;
    }
    await loadDrafts();
    renderAll();
}

/**
 * Datum + Uhrzeit aus einem DB-DATETIME (UTC gespeichert) in Ortszeit.
 */
function formatStamp(dt) {
    if (!dt) return '';
    const day = formatInstant(dt, { month: 'short', day: 'numeric', year: 'numeric' }, 'UTC');   // UTC_TIMESTAMP()
    if (!day) return String(dt).slice(0, 10);
    return day + ', ' + formatInstant(dt, { hour: 'numeric', minute: '2-digit' }, 'UTC');
}
/** UTC-DATETIME → lokales ISO-Datum (für das Formular). */
function localIsoDate(dt) {
    return dt ? instantDay(dt, 'UTC') : '';
}
function utcStamp() {
    return new Date().toISOString().slice(0, 19).replace('T', ' ');   // parish-time-ok: a UTC moment for a UTC column
}
function fmtDate(iso) {
    return formatDay(iso, { month: 'short', day: 'numeric', year: 'numeric' });
}

// ============================================================
// MODUS: Editor (eigener offener Entwurf) oder Leseansicht — Kopf, Hinweis, Buttons
// ============================================================

function setHubMode(mode) {
    const isArchive = mode === 'archive';
    const editor = $('#crqEditor'); if (editor) editor.hidden = isArchive;
    const view = $('#reimbArchiveView'); if (view) view.hidden = !isArchive;
    const d = isArchive ? byId(currentArchiveId) : drafts.find(x => String(x.id) === String(currentDraftId));
    const hdr = $('#reimbHubHeader'); if (hdr) hdr.textContent = d ? (d.Title || 'Check Request') : 'Check Request';
    const st = $('#crqStatus'); if (st) st.innerHTML = d ? statusBadge(d) : '';
    const total = $('#draftEditTotal'); if (total) total.textContent = formatMoney(d ? getDraftTotal(d.id) : 0);
    const t = $('#draftEditTotal')?.closest('.check-total'); if (t) t.hidden = !d;
    renderNotice(d);
    renderActions(d, isArchive);
}

function renderNotice(d) {
    const box = $('#crqNotice');
    if (!box) return;
    let html = '';
    if (d && statusOf(d) === 'returned' && d.ReturnNote) {
        html = `<div class="crq-notice crq-notice--warn"><strong>Returned by the Music Director:</strong> ${escapeHtml(d.ReturnNote)}<br>Please change what is needed and submit again.</div>`;
    } else if (d && statusOf(d) === 'submitted') {
        html = `<div class="crq-notice crq-notice--info">${isMine(d) ? 'Submitted — waiting for the Music Director’s approval.' : `Submitted by ${escapeHtml(personName(d.OwnerID) || 'someone')} on ${escapeHtml(formatStamp(d.SubmittedAt))}.`}</div>`;
    } else if (d && statusOf(d) === 'approved') {
        html = `<div class="crq-notice crq-notice--info">Approved by ${escapeHtml(personName(d.ApprovedBy) || 'the Music Director')} on ${escapeHtml(formatStamp(d.ApprovedAt))}. Print the PDF (form with signature + receipts) and hand it in.</div>`;
    }
    box.innerHTML = html;
}

/** Buttons je nach Status und Rolle. */
function renderActions(d, isArchive) {
    const bar = $('#crqActions');
    if (!bar) return;
    const btn = (act, label, cls = 'btn-secondary', extra = '') => `<button type="button" class="btn ${cls}" data-act="${act}" ${extra}>${label}</button>`;
    let html = '';
    if (d && !isArchive) {
        // Keine Vorschau mehr im Entwurf (Wunsch des Nutzers 30.09.2026); Abstand zwischen Löschen und Abschicken
        html = btn('delete', 'Delete Draft', 'btn-danger crq-btn-delete')
             + (approver ? btn('approve', 'Approve &amp; sign', 'btn-primary') : btn('submit', 'Submit for approval', 'btn-primary'));
    } else if (d) {
        const s = statusOf(d);
        const pdfLabel = s === 'approved' || s === 'finalized' ? 'Download / print PDF' : 'Preview PDF';
        html = btn('download', pdfLabel);
        if (s === 'submitted' && isMine(d) && !approver) html = btn('withdraw', 'Withdraw') + html;
        if (s === 'submitted' && approver) html += btn('return', 'Return…') + btn('approve', 'Approve &amp; sign', 'btn-primary');
        if (s === 'approved' && approver) html = btn('unapprove', 'Undo approval') + html
            + btn('forward', 'Forward to Finance', 'btn-primary', 'disabled title="Coming soon — digital forwarding is being set up"');
    }
    bar.innerHTML = html;
}

async function onAction(e) {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (!act || busy) return;
    const btn = e.target.closest('[data-act]');
    busy = true;
    btn.disabled = true;
    try {
        if (act === 'group_request' || act === 'group_withdraw') await groupAction(act);
    else if (act === 'delete') await deleteCurrentDraft();
        else if (act === 'preview' || act === 'download') await previewPdf(act === 'download');
        else if (act === 'submit') await submitCurrent();
        else if (act === 'approve') await approveRequest();
        else if (act === 'withdraw') await workflow('withdraw', currentArchiveId, 'Withdrawn — you can change the request again.');
        else if (act === 'return') await returnRequest();
        else if (act === 'unapprove') {
            if (await confirmDialog({ title: 'Undo approval?', message: 'Your signature is removed and the request waits for approval again.', confirmText: 'Undo approval' })) {
                await workflow('unapprove', currentArchiveId, 'Approval removed');
            }
        }
    } finally {
        busy = false;
        if (btn.isConnected) btn.disabled = false;
    }
}

// ============================================================
// GRUPPENLEITER: Check Requests der Ensemble-Musiker (Timesheets Kind check_request)
// ============================================================

const GROUP_STATUS = { draft: 'Not requested yet', submitted: 'Requested — waiting for approval', approved: 'Approved', returned: 'Returned' };
const groupById = (id) => groupSheets.find(s => String(s.id) === String(id));
const periodText = (s) => `${formatDay(s.StartDate, { month: 'short', day: 'numeric' })} – ${fmtDate(s.EndDate)}`;
const groupBadge = (s) => `<span class="crq-status crq-status--${escapeHtml(s.Status)}">${escapeHtml(s.Status === 'submitted' ? 'Requested' : GROUP_STATUS[s.Status] || s.Status)}</span>`;

async function loadGroupSheets() {
    try {
        groupSheets = (await apiJson('/api/check-requests.php?action=group_sheets')).sheets || [];
    } catch (e) {
        logger.warn('[CheckRequests] group sheets', e);
        groupSheets = [];
    }
}

function renderGroupSidebar() {
    const block = $('#crqGroupBlock');
    if (block) block.hidden = !groupSheets.length;
    const list = $('#crqGroupList');
    if (!list) return;
    list.innerHTML = groupSheets.map(s => `
        <div class="reimb-sidebar-item ${String(s.id) === String(currentGroupId) ? 'is-active' : ''}" data-group-id="${escapeHtml(String(s.id))}">
            <div class="reimb-sidebar-title">${escapeHtml(s.PersonName || 'Musician')}</div>
            <div class="reimb-sidebar-meta"><span>${formatMoney(s.total)}</span><span>${escapeHtml(periodText(s))}</span></div>
            ${groupBadge(s)}
        </div>`).join('');
    // Andere Listen: nichts markieren, solange ein Ensemble-Zettel offen ist
    if (currentGroupId) $$('#reimbHubSidebarList .is-active, #crqApproveList .is-active, #reimbHubArchiveList .is-active').forEach(el => el.classList.remove('is-active'));
}

function renderGroupView() {
    const s = groupById(currentGroupId);
    const editor = $('#crqEditor'); if (editor) editor.hidden = true;
    const view = $('#reimbArchiveView');
    if (view) view.hidden = false;
    const hdr = $('#reimbHubHeader'); if (hdr) hdr.textContent = s ? `Check request: ${s.PersonName}` : 'Check Request';
    const st = $('#crqStatus'); if (st) st.innerHTML = s ? groupBadge(s) : '';
    const total = $('#draftEditTotal'); if (total) total.textContent = formatMoney(s?.total || 0);
    const t = $('#draftEditTotal')?.closest('.check-total'); if (t) t.hidden = !s;
    const box = $('#crqNotice');
    if (box) {
        let html = '';
        if (s?.Status === 'draft') html = 'Please check the entries. “Request check” sends it to the Music Director for approval.';
        else if (s?.Status === 'submitted') html = `Requested by ${escapeHtml(s.RequesterName || 'you')}${s.SubmittedAt ? ` on ${escapeHtml(fmtDate(String(s.SubmittedAt).slice(0, 10)))}` : ''} — waiting for the Music Director’s approval.`;
        else if (s?.Status === 'approved') html = `Approved by ${escapeHtml(s.ApproverName || 'the Music Director')}${s.ApprovedAt ? ` on ${escapeHtml(fmtDate(String(s.ApprovedAt).slice(0, 10)))}` : ''}.`;
        box.innerHTML = html ? `<div class="crq-notice crq-notice--info">${html}</div>` : '';
    }
    const bar = $('#crqActions');
    if (bar) {
        const open = s && s.PeriodStatus === 'open';
        bar.innerHTML = !open ? ''
            : s.Status === 'draft' ? '<button type="button" class="btn btn-primary" data-act="group_request">Request check</button>'
            : s.Status === 'submitted' ? '<button type="button" class="btn btn-secondary" data-act="group_withdraw">Withdraw request</button>' : '';
    }
    if (!view) return;
    if (!s) { view.innerHTML = ''; return; }
    const rows = s.lines.map(l => `
        <tr>
            <td class="ra-date">${escapeHtml(fmtDate(l.EventDate) || '—')}</td>
            <td>${escapeHtml(l.EventName || '—')}${l.Group ? `<div class="crq-owner">${escapeHtml(l.Group)}</div>` : ''}</td>
            <td class="ra-amount">${l.Amount === null ? '—' : formatMoney(l.Amount)}</td>
        </tr>`).join('');
    view.innerHTML = `
        <dl class="reimb-archive-meta">
            <div class="ra-meta-cell"><dt>Payable to</dt><dd>${escapeHtml(s.PersonName || '—')}</dd></div>
            <div class="ra-meta-cell"><dt>Pay period</dt><dd>${escapeHtml(periodText(s))}</dd></div>
            <div class="ra-meta-cell"><dt>Total</dt><dd>${formatMoney(s.total)}</dd></div>
        </dl>
        <div class="reimb-archive-table-wrap">
            <table class="reimb-archive-table">
                <thead><tr><th>Date</th><th>Service</th><th>Amount</th></tr></thead>
                <tbody>${rows}</tbody>
                <tfoot><tr><td colspan="2">Total</td><td class="ra-amount">${formatMoney(s.total)}</td></tr></tfoot>
            </table>
        </div>
        <p class="reimb-archive-notes">Something wrong (missing service, wrong amount)? Please tell the Music Director before requesting.</p>`;
}

async function groupAction(act) {
    const s = groupById(currentGroupId);
    if (!s) return;
    if (act === 'group_request' && !(await confirmDialog({ title: 'Request check?', message: `${s.PersonName} — ${formatMoney(s.total)} for ${periodText(s)}. It goes to the Music Director for approval.`, confirmText: 'Request check' }))) return;
    try {
        const res = await apiJson('/api/check-requests.php', { method: 'POST', body: { action: act, sheetId: s.id } });
        const i = groupSheets.findIndex(x => String(x.id) === String(s.id));
        if (i >= 0 && res.sheet) groupSheets[i] = res.sheet;
        notify.success(act === 'group_request' ? 'Check requested — sent to the Music Director' : 'Request withdrawn');
    } catch (e) {
        notify.error(e?.message || 'Could not save');
    }
    renderAll();
}

// ============================================================
// LESEANSICHT (eingereicht, genehmigt, alt)
// ============================================================

function renderArchiveView() {
    const view = $('#reimbArchiveView');
    if (!view) return;
    const d = byId(currentArchiveId);
    if (!d) { view.innerHTML = ''; return; }

    const items = getItemsForDraft(d.id);
    const total = getDraftTotal(d.id);
    const c = parseCheckData(d);
    const showBudget = approver && !!c;                       // alte Reimbursements ohne Budget-Spalte
    const editBudget = showBudget && statusOf(d) === 'submitted';
    const rows = items.map(it => {
        const recs = getReceiptsForItem(it.id);
        const links = recs.length
            ? recs.map(r => `<a class="receipt-link" href="/api/reimbursement-receipts.php?action=download&id=${encodeURIComponent(r.id)}"
                   target="_blank" rel="noopener" title="${escapeHtml(r.FileName || '')}">${escapeHtml(truncateFileName(r.FileName || 'receipt', 28))}</a>`).join('')
            : '<span class="reimb-archive-noreceipt">no receipt</span>';
        return `
            <tr>
                <td class="ra-date">${escapeHtml(fmtDate(it.Datum) || '—')}</td>
                <td>${escapeHtml(it.Vendor || '—')}</td>
                ${showBudget ? `<td class="ra-budget">${editBudget ? budgetSelect(it.id, it.BudgetLineID) : escapeHtml(lineById(it.BudgetLineID)?.Name || '—')}</td>` : ''}
                <td class="ra-amount">${formatMoney(parseFloat(it.Betrag) || 0)}</td>
                <td class="ra-receipts">${links}</td>
            </tr>`;
    }).join('');
    const cell = (label, value) => `<div class="ra-meta-cell"><dt>${label}</dt><dd>${value}</dd></div>`;
    const sig = statusOf(d) === 'approved' && d.SupervisorSignature
        ? `<div class="crq-sign"><span class="crq-requester">Supervisor approval:</span><img src="${escapeHtml(d.SupervisorSignature)}" alt="Signature"><span class="crq-requester">${escapeHtml(formatStamp(d.ApprovedAt))}</span></div>` : '';

    view.innerHTML = `
        <dl class="reimb-archive-meta">
            ${cell('Person requesting', escapeHtml(c?.requester || personName(d.OwnerID) || '—'))}
            ${cell('Payable to', escapeHtml(c?.name || '—'))}
            ${cell('Address', escapeHtml([c?.street, [c?.city, [c?.state, c?.zip].filter(Boolean).join(' ')].filter(Boolean).join(', ')].filter(Boolean).join(', ') || '—'))}
            ${cell('Date needed', escapeHtml(c?.needed ? fmtDate(c.needed) : '—'))}
            ${c ? cell('Check delivery', escapeHtml(CR_DELIVERY[c.delivery === 'pickup' ? 'pickup' : 'mail'])) : ''}
            ${cell('Total', formatMoney(total))}
        </dl>
        ${c?.reason ? `<p class="reimb-archive-notes"><strong>Reason:</strong> ${escapeHtml(c.reason)}</p>` : ''}
        ${d.Notes && isMine(d) ? `<p class="reimb-archive-notes">${escapeHtml(d.Notes)}</p>` : ''}
        <div class="reimb-archive-table-wrap">
            <table class="reimb-archive-table">
                <thead><tr><th>Date</th><th>Vendor / payee</th>${showBudget ? '<th>Budget</th>' : ''}<th>Amount</th><th>Receipt</th></tr></thead>
                <tbody>${rows}</tbody>
                <tfoot><tr><td colspan="${showBudget ? 3 : 2}">Total</td><td class="ra-amount">${formatMoney(total)}</td><td></td></tr></tfoot>
            </table>
        </div>
        ${sig}`;
}

// ============================================================
// EDITOR (eigener offener Entwurf)
// ============================================================

function loadCurrentIntoEditor() {
    const d = drafts.find(x => String(x.id) === String(currentDraftId));
    const title = $('#draftEditTitle');
    const notes = $('#draftEditNotes');
    const metaRow = title?.closest('.draft-meta-row');
    metaDirty = false;
    clearTimeout(metaSaveTimer);
    currentArchiveId = null;

    if (!d) {
        currentDraftId = null;
        if (metaRow) metaRow.hidden = true;
        renderCheckBox(null);
        const container = $('#draftEditItemsContainer');
        if (container) {
            container.innerHTML = `
                <div class="reimb-editor-empty">
                    <p>No open draft. Start a new check request — for your own expenses or to pay someone else.</p>
                    <button type="button" class="btn btn-primary" id="draftEmptyNew">+ New Check Request</button>
                </div>`;
            $('#draftEmptyNew')?.addEventListener('click', createNewDraftFromSidebar);
        }
        setHubMode('draft');
        return;
    }

    if (metaRow) metaRow.hidden = false;
    if (title) title.value = d.Title || '';
    if (notes) notes.value = d.Notes || '';
    renderCheckBox(d);
    renderEditorRows();
    setHubMode('draft');
}

async function createDraftRecord() {
    const title = `Check Request ${fmtDate(parishToday())}`;
    try {
        const result = await apiJson('/api/db-proxy.php?table=ReimbursementDrafts', {
            method: 'POST', body: { fields: { Title: title, Status: 'draft', OwnerID: parseInt(meId(), 10), CheckData: JSON.stringify(await defaultCheckData()) } }
        });
        const id = insertedId(result);
        if (!id) throw new Error('No ID returned');
        return id;
    } catch (err) {
        logger.error('[CheckRequests] createDraftRecord:', err);
        notify.error('Could not create the check request: ' + err.message);
        return null;
    }
}

async function createNewDraftFromSidebar() {
    if (creatingDraft) return;
    creatingDraft = true;
    const btn = $('#reimbHubNew');
    if (btn) btn.disabled = true;
    try {
        await flushPendingSaves();
        const newId = await createDraftRecord();
        if (!newId) return;
        await loadDrafts();
        currentDraftId = newId;
        currentArchiveId = null;
        currentGroupId = null;
        renderAll();
    } finally {
        creatingDraft = false;
        if (btn) btn.disabled = false;
    }
}

async function deleteCurrentDraft() {
    if (!currentDraftId) return;
    const d = drafts.find(x => String(x.id) === String(currentDraftId));
    const ok = await confirmDialog({
        title: 'Delete Draft',
        message: `Delete "${d?.Title || 'this draft'}" and all its receipts?`,
        confirmText: 'Delete',
        danger: true
    });
    if (!ok) return;

    const draftId = currentDraftId;
    cancelPendingSavesForDraft(draftId);
    try {
        // Erst die Belege samt Dateien — die FK-Kaskade raeumt nur die DB-Zeilen, nicht die Dateien.
        await apiJson('/api/reimbursement-receipts.php?action=delete_all', { method: 'POST', body: { draftId: parseInt(draftId) } });
        await apiJson(`/api/db-proxy.php?table=ReimbursementDrafts&id=${encodeURIComponent(draftId)}`, { method: 'DELETE' });
        notify.success('Draft deleted');
    } catch (err) {
        logger.error('[CheckRequests] delete failed:', err);
        notify.error('Could not delete draft: ' + err.message);
    }
    await loadDrafts();
    currentDraftId = drafts.length ? [...drafts].sort(byRecent)[0].id : null;
    renderAll();
}

// ============================================================
// KOPF: Person requesting + Check payable to (Suchfeld), Date needed, Reason
// ============================================================

/** CheckData eines Antrags (JSON) — null bei alten Reimbursements. */
function parseCheckData(draft) {
    if (!draft?.CheckData) return null;
    try { const c = JSON.parse(draft.CheckData); return c && typeof c === 'object' ? c : null; } catch { return null; }
}

/** Vorbelegung: die angemeldete Person selbst (eigene Auslagen) mit ihrer Anschrift. */
async function defaultCheckData() {
    const me = authService.getUser?.() || {};
    const u = users.find(x => String(x.BenutzerID || x.id) === String(me.id));
    let name = u ? `${u.Vorname || ''} ${u.Nachname || ''}`.trim() : `${me.vorname || ''} ${me.nachname || ''}`.trim();
    let address = u?.Address || u?.Adresse || me.address || '';
    if (me.id && !address) {
        try { const full = await loadFullUser(me.id); address = full?.Address || ''; name = name || `${full?.Vorname || ''} ${full?.Nachname || ''}`.trim(); } catch { /* bleibt leer */ }
    }
    const a = splitAddress(address);
    return {
        payeeRef: me.id ? `u:${me.id}` : '', name, street: a.street, city: a.city, state: a.state, zip: a.zip,
        needed: addDaysISO(parishToday(), 7), reason: '', requester: name, delivery: 'mail',
    };
}

function addressLine(c) {
    return [c.street, [c.city, [c.state, c.zip].filter(Boolean).join(' ')].filter(Boolean).join(', ')].filter(Boolean).join(', ');
}

/**
 * Empfänger = eine Person aus der Benutzerliste (die Benutzer sind die Personensammlung — ein Eintrag
 * heißt nicht, dass die Person Zugang zur App hat). Normale Benutzer stellen Check Requests nur für
 * sich selbst (fester Name, kein Suchfeld); Admins wählen jede Person oder legen eine neue an.
 * Seit 30.09.2026 — vorher gab es daneben eine eigene Payee-Liste (CheckPayees).
 */
const isAdmin = () => authService.isAdmin?.() === true;

/** <option>-Liste aller Personen (Benutzer), Anschrift in data-*. */
function peopleOptions() {
    const active = (u) => { const a = u.Aktiv; return a === undefined || a === null || a === '' || (a != 0 && a !== '0' && a !== false); };
    return '<option value="">Search a person…</option>' + users.filter(u => (u.Vorname || u.Nachname) && active(u))
        .sort((a, b) => String(a.Nachname || '').localeCompare(String(b.Nachname || '')) || String(a.Vorname || '').localeCompare(String(b.Vorname || '')))
        .map(u => {
            const ad = splitAddress(u.Address || u.Adresse || '');
            const label = `${u.Nachname || ''}, ${u.Vorname || ''}`.replace(/^,\s*|,\s*$/g, '');
            return `<option value="u:${escapeHtml(String(u.BenutzerID || u.id))}" data-name="${escapeHtml(`${u.Vorname || ''} ${u.Nachname || ''}`.trim())}" data-street="${escapeHtml(ad.street)}" data-city="${escapeHtml(ad.city)}" data-state="${escapeHtml(ad.state)}" data-zip="${escapeHtml(ad.zip)}">${escapeHtml(label)}</option>`;
        }).join('');
}

/** Kopf des geöffneten Entwurfs zeichnen (alte Entwürfe ohne CheckData: Vorbelegung). */
async function renderCheckBox(draft) {
    const box = $('#draftCheckBox');
    if (!box) return;
    if (!draft) { box.hidden = true; box.innerHTML = ''; return; }
    let c = parseCheckData(draft) || await defaultCheckData();
    if (String(currentDraftId) !== String(draft.id)) return;   // inzwischen anderer Entwurf
    const admin = isAdmin();
    // Normale Benutzer: immer an sich selbst (auch bei alten Entwürfen mit anderem Empfänger)
    if (!admin && c.payeeRef !== `u:${meId()}`) c = { ...c, ...(await defaultCheckData()), needed: c.needed, reason: c.reason, delivery: c.delivery };
    const requester = personName(draft.OwnerID) || c.requester || '';
    const v = (x) => escapeHtml(x || '');
    const missing = !c.street || !c.city;
    box.hidden = false;
    box.innerHTML = `
        <h4 class="cr-h">Check payable to</h4>
        <div class="cr-box">
            ${admin ? `
            <div class="crq-requester">Person requesting: <strong>${v(requester)}</strong></div>
            <div class="form-row">
                <div class="field-group cr-grow">
                    <label for="ckPayee">Payable to</label>
                    <select id="ckPayee" class="field-select">${peopleOptions()}</select>
                </div>
            </div>` : `
            <div class="crq-requester">Person requesting &amp; payable to: <strong>${v(c.name || requester)}</strong></div>
            <input type="hidden" id="ckPayee" value="u:${escapeHtml(meId())}">`}
            <div class="crq-address ${missing ? 'is-missing' : ''}" id="ckAddressLine">
                <span id="ckAddressText">${missing ? 'No address yet — please add it.' : v(addressLine(c))}</span>
                <button type="button" class="crq-linkbtn" id="ckAddressEdit">${missing ? 'Add address' : 'Edit address'}</button>
                ${admin ? '<button type="button" class="crq-linkbtn" id="ckNewPayee">+ New person</button>' : ''}
            </div>
            <input type="hidden" id="ckName" value="${v(c.name)}">
            <div class="form-row" id="ckAddressFields" ${missing ? '' : 'hidden'}>
                <div class="field-group cr-grow" id="ckNameGroup" hidden><label for="ckNameInput">First and last name</label><input type="text" id="ckNameInput" class="field-input" value="${v(c.name)}"></div>
                <div class="field-group cr-grow"><label for="ckStreet">Street</label><input type="text" id="ckStreet" class="field-input" value="${v(c.street)}"></div>
                <div class="field-group cr-city"><label for="ckCity">City</label><input type="text" id="ckCity" class="field-input" value="${v(c.city)}"></div>
                <div class="field-group cr-state"><label for="ckState">State</label><input type="text" id="ckState" class="field-input" maxlength="2" value="${v(c.state)}"></div>
                <div class="field-group cr-zip"><label for="ckZip">Zip</label><input type="text" id="ckZip" class="field-input" maxlength="10" value="${v(c.zip)}"></div>
                <div class="field-group" id="ckSavePayeeGroup" hidden><label>&nbsp;</label><button type="button" class="btn btn-secondary btn-sm" id="ckSavePayee">Save person</button></div>
            </div>
            <div class="form-row">
                <div class="field-group cr-col-date"><label for="ckNeeded">Date needed</label><input type="text" id="ckNeeded" class="field-input"></div>
                <div class="field-group cr-grow"><label for="ckReason">Reason for payment</label><input type="text" id="ckReason" class="field-input" maxlength="250" value="${v(c.reason)}" placeholder="e.g. Reimbursement for music purchases, Sept 2026"></div>
                <div class="field-group cr-col-delivery"><label for="ckDelivery">Check delivery</label>
                    <select id="ckDelivery" class="field-select">${Object.entries(CR_DELIVERY).map(([k, t]) => `<option value="${k}"${k === (c.delivery === 'pickup' ? 'pickup' : 'mail') ? ' selected' : ''}>${t}</option>`).join('')}</select></div>
            </div>
        </div>
        <h4 class="cr-h">Items &amp; receipts <span class="crq-owner">(max. ${CR_ITEM_ROWS} per check request)</span></h4>`;

    try { payeeSelect?.destroy(); } catch { /* schon weg */ }
    payeeSelect = null;
    if (admin) {
        const sel = $('#ckPayee');
        sel.value = String(c.payeeRef || '').startsWith('u:') ? c.payeeRef : '';
        payeeSelect = new SearchableSelect(sel, {
            placeholder: 'Search a person…',
            onChange: () => {
                const d = sel.selectedOptions[0]?.value ? sel.selectedOptions[0].dataset : null;
                if (d) {
                    $('#ckName').value = d.name || ''; $('#ckNameInput').value = d.name || '';
                    $('#ckStreet').value = d.street || ''; $('#ckCity').value = d.city || '';
                    $('#ckState').value = d.state || ''; $('#ckZip').value = d.zip || '';
                    $('#ckNameGroup').hidden = true; $('#ckSavePayeeGroup').hidden = true;
                    showAddressFields(!d.street || !d.city);
                    syncAddressLine();
                }
                scheduleMetaSave();
            }
        });
        payeeSelect.dropdown?.classList.add('light-theme');
        $('#ckNewPayee').addEventListener('click', startNewPayee);
        $('#ckSavePayee').addEventListener('click', savePayeeFromForm);
    }
    attachUsDateInput($('#ckNeeded'), { initial: c.needed || '', showPreview: false });
    box.querySelectorAll('#ckAddressFields input, #ckNeeded, #ckReason').forEach(el => {
        el.addEventListener('input', () => { syncAddressLine(); scheduleMetaSave(); });
        el.addEventListener('change', scheduleMetaSave);
    });
    $('#ckDelivery').addEventListener('change', () => { syncAddressLine(); scheduleMetaSave(); });
    $('#ckAddressEdit').addEventListener('click', () => showAddressFields($('#ckAddressFields').hidden));
    if (!parseCheckData(draft) || (!admin && parseCheckData(draft)?.payeeRef !== `u:${meId()}`)) scheduleMetaSave();   // Vorbelegung sichern
}

function showAddressFields(show) {
    const f = $('#ckAddressFields'); if (f) f.hidden = !show;
}

function syncAddressLine() {
    const c = collectCheckData();
    const t = $('#ckAddressText');
    if (!c || !t) return;
    if ($('#ckNameGroup') && !$('#ckNameGroup').hidden) $('#ckName').value = c.name = ($('#ckNameInput')?.value || '').trim();
    const missing = !c.street || !c.city;
    t.textContent = missing ? (c.delivery === 'pickup' ? 'No address (not needed for pick-up).' : 'No address yet — please add it.') : addressLine(c);
    $('#ckAddressLine')?.classList.toggle('is-missing', missing && c.delivery !== 'pickup');
}

/** Admin: neue Person (ohne App-Zugang) — Name + Anschrift eintippen, dann „Save person". */
function startNewPayee() {
    try { payeeSelect?.setValue?.(''); } catch { /* noop */ }
    const sel = $('#ckPayee'); if (sel) sel.value = '';
    ['#ckName', '#ckNameInput', '#ckStreet', '#ckCity', '#ckState', '#ckZip'].forEach(s => { const el = $(s); if (el) el.value = ''; });
    $('#ckNameGroup').hidden = false;
    $('#ckSavePayeeGroup').hidden = false;
    showAddressFields(true);
    syncAddressLine();
    $('#ckNameInput')?.focus();
    scheduleMetaSave();
}

/** Kopf aus dem Formular lesen — null, wenn keiner angezeigt wird. */
function collectCheckData() {
    if (!$('#ckName')) return null;
    const val = (sel) => ($(sel)?.value || '').trim();
    const nameInputShown = $('#ckNameGroup') && !$('#ckNameGroup').hidden;
    return {
        payeeRef: $('#ckPayee')?.value || '',
        requester: personName(drafts.find(x => String(x.id) === String(currentDraftId))?.OwnerID) || '',
        name: nameInputShown ? val('#ckNameInput') : val('#ckName'),
        street: val('#ckStreet'), city: val('#ckCity'), state: val('#ckState').toUpperCase(), zip: val('#ckZip'),
        needed: parseUsDate(val('#ckNeeded')) || '',
        reason: val('#ckReason'),
        delivery: $('#ckDelivery')?.value === 'pickup' ? 'pickup' : 'mail',
    };
}

/** Prüfung vor dem Einreichen (der Server prüft dasselbe). @returns {string} Fehlermeldung oder '' */
function checkDataProblem(c, items) {
    if (!c?.name || !String(c.payeeRef || '').startsWith('u:')) return 'Please choose who the check is payable to (or save the new person first)';
    if (c.delivery !== 'pickup' && (!c.street || !c.city)) return 'The payee needs an address (street and city) — or choose “Pick up at office”';
    if (!c.reason) return 'Please enter the reason for payment';
    if (!items.length) return 'Add at least one item';
    if (items.length > CR_ITEM_ROWS) return `A check request has room for ${CR_ITEM_ROWS} items — please move the others to a new draft`;
    if (items.some(it => !it.Vendor || !it.Datum || !((parseFloat(it.Betrag) || 0) > 0))) return 'Every item needs a date, a vendor/payee and an amount';
    return '';
}

let savingPayee = false;
/** Admin: neue Person in der Benutzerliste anlegen (ohne Passwort = kein App-Zugang) und auswählen. */
async function savePayeeFromForm() {
    if (savingPayee) return;
    const c = collectCheckData();
    if (!c?.name) { notify.error('Name is required'); return; }
    if (!c.street || !c.city) { notify.error('Address and city are required'); return; }
    const parts = c.name.split(/\s+/);
    const fields = { Vorname: parts.length > 1 ? parts.slice(0, -1).join(' ') : parts[0], Nachname: parts.length > 1 ? parts[parts.length - 1] : '', Address: addressLine(c), Aktiv: 1 };
    savingPayee = true;
    try {
        const id = insertedId(await apiJson('/api/db-proxy.php?table=Benutzer', { method: 'POST', body: { fields } }));
        users = ((await dataService.load('Benutzer', true)) || []).map(x => (x.fields ? { id: x.id, ...x.fields } : x));
        const sel = $('#ckPayee');
        if (sel) {
            sel.innerHTML = peopleOptions();
            payeeSelect?.refresh?.();
            if (id) { sel.value = `u:${id}`; payeeSelect?.setValue?.(`u:${id}`); }
        }
        $('#ckName').value = c.name;
        $('#ckNameGroup').hidden = true;
        $('#ckSavePayeeGroup').hidden = true;
        showAddressFields(false);
        syncAddressLine();
        scheduleMetaSave();
        notify.success(`"${c.name}" added to the people list (no app access)`);
    } catch (err) {
        logger.error('[CheckRequests] save person', err);
        notify.error('Could not save the person: ' + err.message);
    } finally {
        savingPayee = false;
    }
}

/** Anschrift aus dem Antrag ins Benutzerprofil zurückschreiben, wenn sie dort fehlt oder anders ist. */
async function saveUserAddress(check) {
    const id = String(check?.payeeRef || '').startsWith('u:') ? check.payeeRef.slice(2) : '';
    if (!id || !check.street || !check.city) return;
    if (!isAdmin() && id !== meId()) return;
    const u = users.find(x => String(x.BenutzerID || x.id) === id);
    const next = addressLine(check);
    if (u && String(u.Address || '').trim() === next) return;
    await apiJson(`/api/db-proxy.php?table=Benutzer&id=${encodeURIComponent(id)}`, { method: 'PUT', body: { fields: { Address: next } } });
    if (u) u.Address = next;
}

// ============================================================
// TITEL / NOTIZ / KOPF SPEICHERN
// ============================================================

async function saveDraftMeta() {
    if (!currentDraftId || !metaDirty) return;
    metaDirty = false;
    const draftId = currentDraftId;
    const fields = {
        Title: $('#draftEditTitle')?.value?.trim() || 'Untitled',
        Notes: $('#draftEditNotes')?.value || null,
    };
    const check = collectCheckData();
    if (check) fields.CheckData = JSON.stringify(check);
    try {
        await apiJson(`/api/db-proxy.php?table=ReimbursementDrafts&id=${encodeURIComponent(draftId)}`, {
            method: 'PUT', body: { fields }
        });
        const d = allRequests.find(x => String(x.id) === String(draftId));
        if (d) Object.assign(d, fields);
        renderSidebar();
        const hdr = $('#reimbHubHeader'); if (hdr && String(currentDraftId) === String(draftId)) hdr.textContent = fields.Title;
    } catch (err) {
        metaDirty = true;   // beim naechsten Flush erneut versuchen
        logger.error('[CheckRequests] saveDraftMeta:', err);
        notify.error('Could not save the draft details: ' + err.message);
        throw err;
    }
}

function scheduleMetaSave() {
    metaDirty = true;
    clearTimeout(metaSaveTimer);
    metaSaveTimer = setTimeout(() => { saveDraftMeta().catch(() => { /* gemeldet */ }); }, 600);
}

// ============================================================
// EVENT WIRING (einmal pro Element — init() läuft bei jedem Tab-Wechsel)
// ============================================================

function bindOnce(el, event, handler) {
    if (!el) return;
    const flag = `crqBound${event}`;
    if (el.dataset[flag]) return;
    el.dataset[flag] = '1';
    el.addEventListener(event, handler);
}

function setupEventListeners() {
    bindOnce($('#reimbHubNew'), 'click', createNewDraftFromSidebar);
    bindOnce($('#draftEditTitle'), 'input', scheduleMetaSave);
    bindOnce($('#draftEditNotes'), 'input', scheduleMetaSave);
    bindOnce($('#crqActions'), 'click', onAction);
    ['#reimbHubSidebarList', '#crqApproveList', '#crqGroupList', '#reimbHubArchiveList'].forEach(s => bindOnce($(s), 'click', onSidebarClick));
    bindOnce($('#reimbArchiveView'), 'change', onArchiveBudgetChange);
    bindOnce($('#crqHistSearch'), 'input', (e) => { histQuery = e.target.value; renderSidebar(); });
}

/** Genehmiger ordnet einer eingereichten Position die Budget-Unterkategorie zu. */
async function onArchiveBudgetChange(e) {
    const sel = e.target.closest('.crq-budget');
    if (!sel) return;
    const id = sel.dataset.budgetItem;
    const BudgetLineID = parseInt(sel.value, 10) || null;
    try {
        await apiJson(`/api/db-proxy.php?table=ReimbursementDraftItems&id=${encodeURIComponent(id)}`, { method: 'PUT', body: { fields: { BudgetLineID } } });
        const it = draftItems.find(x => String(x.id) === String(id));
        if (it) it.BudgetLineID = BudgetLineID;
    } catch (err) {
        notify.error('Could not save the budget category: ' + err.message);
        renderArchiveView();
    }
}

// ============================================================
// ABLAUF: einreichen, genehmigen (Unterschrift), zurückgeben, zurückziehen
// ============================================================

async function workflow(action, draftId, successMsg, extra = {}) {
    try {
        await apiJson('/api/check-requests.php', { method: 'POST', body: { action, draftId: parseInt(draftId, 10), ...extra } });
        cancelPendingSavesForDraft(draftId);   // eingereicht/genehmigt → gesperrt, nichts mehr nachspeichern
        notify.success(successMsg);
    } catch (err) {
        logger.error(`[CheckRequests] ${action}`, err);
        notify.error(err.message || 'Something went wrong');
        return false;
    }
    await loadDrafts();
    // Nach dem Ablauf: eigener Entwurf wieder offen → Editor, sonst Leseansicht
    const d = byId(draftId);
    if (d && isMine(d) && EDITABLE.includes(statusOf(d))) { currentDraftId = String(d.id); currentArchiveId = null; }
    else { currentArchiveId = d ? String(d.id) : null; currentDraftId = null; }
    renderAll();
    return true;
}

/** Offene Änderungen sichern + Stand prüfen. @returns {object|null} Antrag, wenn vollständig */
async function readyToSend() {
    const check = collectCheckData();
    metaDirty = true;
    if (!(await flushPendingSaves())) { notify.error('Some changes could not be saved — please check the draft.'); return null; }
    await loadDrafts();
    const items = getItemsForDraft(currentDraftId);
    const problem = checkDataProblem(check, items);
    if (problem) { notify.error(problem); return null; }
    return { check, items, total: roundMoney(items.reduce((s, it) => s + (parseFloat(it.Betrag) || 0), 0)) };
}

async function submitCurrent() {
    if (!currentDraftId) return;
    const r = await readyToSend();
    if (!r) return;
    const ok = await confirmDialog({
        title: 'Submit check request',
        message: `Check to ${r.check.name} for ${formatMoney(r.total)} (${r.items.length} item${r.items.length === 1 ? '' : 's'}). The Music Director gets it for approval — you can't change it while it waits.`
            + (r.total > APPROVAL_LIMIT ? ' Above $2,000, Director of Finance and/or Pastor approval is also required.' : ''),
        confirmText: 'Submit',
    });
    if (!ok) return;
    try { await saveUserAddress(r.check); } catch (e) { logger.warn('[CheckRequests] address', e); }
    await workflow('submit', currentDraftId, 'Submitted — the Music Director has been notified');
}

async function approveRequest() {
    const own = !currentArchiveId && currentDraftId;
    const id = own ? currentDraftId : currentArchiveId;
    const d = byId(id);
    if (!d) return;
    if (own) {
        const r = await readyToSend();
        if (!r) return;
        try { await saveUserAddress(r.check); } catch (e) { logger.warn('[CheckRequests] address', e); }
    }
    await loadDrafts();
    if (getItemsForDraft(id).some(it => !lineById(it.BudgetLineID) || Number(lineById(it.BudgetLineID).Active ?? 1) === 0)) {
        notify.error('Please choose a budget category for every item before approving.');
        renderAll();
        return;
    }
    const total = getDraftTotal(id);
    const sig = await signatureDialog({
        title: 'Approve & sign',
        intro: `${d.Title || 'Check request'} — ${formatMoney(total)}. Your signature goes on the form as supervisor approval.`
            + (total > APPROVAL_LIMIT ? ' Above $2,000 the Director of Finance and/or Pastor must also sign.' : ''),
        confirmText: 'Approve & sign',
    });
    if (!sig) return;
    await workflow('approve', id, 'Approved — the PDF with your signature is ready', { signature: sig });
}

async function returnRequest() {
    const d = byId(currentArchiveId);
    if (!d) return;
    const note = await noteDialog({
        title: 'Return to requester',
        intro: `${personName(d.OwnerID) || 'The requester'} gets the request back and can change it. What needs to be changed?`,
        confirmText: 'Return',
    });
    if (note === null) return;
    await workflow('return', d.id, 'Returned to the requester', { note });
}

// ============================================================
// DIALOGE: Unterschrift (wie Timesheets) und Notiz
// ============================================================

function openDialog(html, onClose) {
    const el = document.createElement('div');
    el.className = 'mm-modal crq-sign-modal';
    el.innerHTML = html;
    document.body.appendChild(el);
    let closed = false;
    const close = () => {
        if (closed) return;
        closed = true;
        try { modalManager.close(el); } catch { /* schon zu */ }
        el.remove();
        onClose?.();
    };
    modalManager.open(el, { closeOnBackdrop: false, closeOnEsc: true, onClose: close });
    return { el, close };
}

/**
 * Unterschrift einholen: hinterlegte (Timesheets → „My signature") verwenden oder zeichnen.
 * @returns {Promise<{mode:'stored'}|{mode:'drawn', image:string, remember:boolean}|null>}
 */
async function signatureDialog({ title, intro, confirmText }) {
    let stored = null;
    try { stored = (await apiJson('/api/check-requests.php?action=signature')).signature; } catch (e) { logger.warn('[CheckRequests] signature', e); }
    return new Promise((resolve) => {
        let result = null;
        let pad = null;
        const { el, close } = openDialog(`
            <div class="crq-modal-title">${escapeHtml(title)}</div>
            ${intro ? `<p class="crq-modal-sub">${escapeHtml(intro)}</p>` : ''}
            <div class="crq-sign-tabs" ${stored ? '' : 'hidden'}>
                <button type="button" class="is-active" data-mode="stored">Use my saved signature</button>
                <button type="button" data-mode="drawn">Draw a new one</button>
            </div>
            <div class="crq-sign-stored" ${stored ? '' : 'hidden'}>${stored ? `<img src="${escapeHtml(stored.Image)}" alt="Saved signature">` : ''}</div>
            <div class="crq-sign-draw" ${stored ? 'hidden' : ''}>
                <canvas class="crq-sign-canvas" aria-label="Sign here"></canvas>
                <div class="crq-sign-stored crq-sign-upload-preview" hidden><img alt="Uploaded signature"></div>
                <div class="crq-sign-row"><span>Sign with your mouse, finger or pencil — or upload a picture of your signature.</span><label class="btn btn-ghost btn-sm">Upload picture<input type="file" accept="image/*" hidden data-upload></label><button type="button" class="btn btn-ghost btn-sm" data-act="clear">Clear</button></div>
                <label class="checkbox-inline"><input type="checkbox" data-remember ${stored ? '' : 'checked'}> Save as my signature for next time</label>
            </div>
            <div class="crq-modal-actions">
                <button type="button" class="btn btn-secondary" data-act="cancel">Cancel</button>
                <button type="button" class="btn btn-primary" data-act="ok">${escapeHtml(confirmText || 'Sign')}</button>
            </div>`, () => { pad?.destroy?.(); resolve(result); });
        let mode = stored ? 'stored' : 'drawn';
        pad = new SignaturePad(el.querySelector('.crq-sign-canvas'));
        // Hochgeladenes Bild ersetzt das Zeichenfeld (05.11.2026, src/components/signature-image.js)
        const upload = attachSignatureUpload({ input: el.querySelector('[data-upload]'), canvas: el.querySelector('.crq-sign-canvas'),
            preview: el.querySelector('.crq-sign-upload-preview'), onError: (m) => notify.warning(m), onReset: () => requestAnimationFrame(() => pad._resize?.()) });
        const setMode = (m) => {
            mode = m;
            el.querySelectorAll('.crq-sign-tabs button').forEach(b => b.classList.toggle('is-active', b.dataset.mode === m));
            el.querySelector('.crq-sign-stored').hidden = m !== 'stored';
            el.querySelector('.crq-sign-draw').hidden = m !== 'drawn';
            if (m === 'drawn') requestAnimationFrame(() => pad._resize?.());
        };
        el.querySelectorAll('.crq-sign-tabs button').forEach(b => b.addEventListener('click', () => setMode(b.dataset.mode)));
        el.addEventListener('click', (e) => {
            const act = e.target.closest('[data-act]')?.dataset.act;
            if (act === 'clear') { pad.clear(); upload.reset(); }
            if (act === 'cancel') close();
            if (act === 'ok') {
                if (mode === 'stored') { result = { mode: 'stored' }; close(); return; }
                const image = upload.image || pad.toDataURL();
                if (!image) { notify.warning('Please sign in the box first.'); return; }
                result = { mode: 'drawn', image, remember: !!el.querySelector('[data-remember]')?.checked };
                close();
            }
        });
        requestAnimationFrame(() => pad._resize?.());
    });
}

/** Freitext abfragen. @returns {Promise<string|null>} */
function noteDialog({ title, intro, confirmText }) {
    return new Promise((resolve) => {
        let result = null;
        const { el, close } = openDialog(`
            <div class="crq-modal-title">${escapeHtml(title)}</div>
            <p class="crq-modal-sub">${escapeHtml(intro)}</p>
            <textarea data-note maxlength="2000" placeholder="e.g. Please add the receipt for the GIA order"></textarea>
            <div class="crq-modal-actions">
                <button type="button" class="btn btn-secondary" data-act="cancel">Cancel</button>
                <button type="button" class="btn btn-primary" data-act="ok">${escapeHtml(confirmText)}</button>
            </div>`, () => resolve(result));
        const ta = el.querySelector('[data-note]');
        setTimeout(() => ta.focus(), 50);
        el.addEventListener('click', (e) => {
            const act = e.target.closest('[data-act]')?.dataset.act;
            if (act === 'cancel') close();
            if (act === 'ok') {
                const v = ta.value.trim();
                if (!v) { notify.warning('Please write a short note.'); return; }
                result = v; close();
            }
        });
    });
}

// ============================================================
// PDF: Check-Request-Formular (mit Unterschrift, wenn genehmigt) + Belege
// ============================================================

/** Zeilen für „Office use only": jede Position eine Zeile; ACCT # und Class Code (= Kontoname) über die Budget-Unterkategorie. */
function officeLines(items) {
    return items.map(it => {
        let notes = String(it.Vendor || '').trim();   // „What for" gibt es seit 30.09.2026 nicht mehr (Budget-Unterkategorie sagt, wofür)
        if (notes.length > 70) notes = notes.slice(0, 68).trimEnd() + '…';
        const line = lineById(it.BudgetLineID);
        const acc = line ? budgetAccounts.find(a => String(a.id) === String(line.AccountID)) : null;
        // Class Code = Name des Kontos (z. B. „Music Supplies"), Wunsch des Nutzers 30.09.2026
        return { acct: acc?.Code || '', cls: acc?.Name || '', amount: roundMoney(parseFloat(it.Betrag) || 0), notes };
    });
}

function pdfFileName(draft) {
    const c = parseCheckData(draft);
    if (!c) {
        const safe = String(draft?.Title || 'Reimbursement').trim().replace(/[^\w\-]+/g, '_').slice(0, 40) || 'Reimbursement';
        return `${safe}-${parishToday()}.pdf`;
    }
    const who = String(c.name || 'payee').replace(/[äöüÄÖÜß]/g, ch => ({ ä: 'ae', ö: 'oe', ü: 'ue', Ä: 'Ae', Ö: 'Oe', Ü: 'Ue', ß: 'ss' }[ch]))
        .normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\w.-]+/g, '-').replace(/-+/g, '-');
    return `${shortDate(formDate(draft)).replace(/\//g, '-')} Check Request ${who}.pdf`;
}

/** Datum auf dem Formular: Tag des Einreichens, solange offen: heute. */
function formDate(draft) {
    return localIsoDate(draft?.SubmittedAt || draft?.FinalizedAt) || parishToday();
}

/** Formular-PDF + Belege. @returns {{ bytes: Uint8Array, skipped: string[] }} */
async function buildDraftPdf(items, draft) {
    const c = parseCheckData(draft);
    let formBytes;
    if (c) {
        const JsPDF = await ensureJsPDF();
        const pdf = new JsPDF('p', 'pt', 'letter');
        await drawCheckRequestPage(pdf, {
            compact: true,
            date: formDate(draft), needed: c.needed || '', requester: c.requester || personName(draft.OwnerID),
            payee: { name: c.name || '', street: c.street || '', city: c.city || '', state: c.state || '', zip: c.zip || '' },
            reason: c.reason || '', delivery: 'mail_above', sendTo: null,
            checkDelivery: c.delivery === 'pickup' ? 'pickup' : 'mail',
            lines: officeLines(items),
            supervisorApproval: statusOf(draft) === 'approved' && draft.SupervisorSignature
                ? { image: draft.SupervisorSignature, date: localIsoDate(draft.ApprovedAt) } : null,
        });
        formBytes = new Uint8Array(pdf.output('arraybuffer'));
    } else {
        // Altes Reimbursement (vor dem 29.09.2026 eingereicht) — altes Formular
        formBytes = await buildReimbursementPdfBytes(items.map(it => ({
            date: it.Datum, vendor: it.Vendor, amount: parseFloat(it.Betrag) || 0, note: it.Notiz || '', account: '', accountLabel: '',
        })));
    }
    const allReceipts = items.flatMap(it => getReceiptsForItem(it.id));
    if (!allReceipts.length) return { bytes: formBytes, skipped: [] };
    return mergePdfWithReceipts(formBytes, allReceipts);
}

function warnSkippedReceipts(skipped) {
    if (!skipped.length) return;
    notify.warning(`${skipped.length} receipt(s) could not be added to the PDF: ${skipped.join(', ')} — please attach them manually.`);
}

/** Vorschau (Entwurf: aktueller Stand, nichts wird eingereicht) bzw. PDF eines Antrags anzeigen/laden. */
async function previewPdf(isDownload) {
    const id = currentArchiveId || currentDraftId;
    if (!id) return;
    // Fenster sofort öffnen (sonst blockiert der Browser das Pop-up nach dem Warten)
    const win = window.open('', '_blank');
    try {
        if (!currentArchiveId) { await flushPendingSaves(); await loadDrafts(); }
        let d = byId(id);
        const items = getItemsForDraft(id);
        if (!items.length) { win?.close(); notify.info('Add at least one item to see the check request'); return; }
        if (!currentArchiveId) {
            const check = collectCheckData();   // Kopf so, wie er gerade im Formular steht
            if (check) d = { ...d, CheckData: JSON.stringify(check) };
        }
        const { bytes, skipped } = await buildDraftPdf(items, d);
        const blob = new Blob([bytes], { type: 'application/pdf' });
        const url = URL.createObjectURL(blob);
        if (win) win.location.href = url;
        else triggerDownload(blob, pdfFileName(d));   // Pop-up blockiert → herunterladen
        setTimeout(() => URL.revokeObjectURL(url), 60000);
        warnSkippedReceipts(skipped);
        if (isDownload) {
            try {
                await apiJson(`/api/db-proxy.php?table=ReimbursementDrafts&id=${encodeURIComponent(id)}`, { method: 'PUT', body: { fields: { LastDownloadedAt: utcStamp() } } });
            } catch (err) { logger.warn('[CheckRequests] LastDownloadedAt not saved:', err); }
        }
    } catch (err) {
        win?.close();
        logger.error('[CheckRequests] PDF failed:', err);
        notify.error('Could not build the PDF: ' + (err.message || 'unknown error'));
    }
}

function triggerDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ============================================================
// POSITIONEN (aus dem früheren Reimbursement-Hub übernommen)
// ============================================================

function renderEditorRows() {
    const container = $('#draftEditItemsContainer');
    if (!container) return;

    const items = getItemsForDraft(currentDraftId).sort((a, b) => (a.id || 0) - (b.id || 0));

    const head = items.length ? `
        <div class="draft-items-head" aria-hidden="true">
            <span>Date</span><span>Vendor / payee</span>${approver ? '<span>Budget</span>' : ''}<span>Amount</span><span>Receipts</span><span></span>
        </div>` : '';
    container.classList.toggle('crq-with-budget', approver);
    container.innerHTML = head + items.map(buildItemRow).join('') + `
        <div class="draft-row-add">
            ${items.length >= CR_ITEM_ROWS
                ? `<button type="button" class="btn btn-secondary" id="draftAddRow" disabled>+ Add Item</button>
                   <span class="crq-owner">${CR_ITEM_ROWS} of ${CR_ITEM_ROWS} items — the form is full. Start a new check request for more.</span>`
                : '<button type="button" class="btn btn-secondary" id="draftAddRow">+ Add Item</button>'}
        </div>
    `;

    // Listeners pro Zeile
    container.querySelectorAll('.draft-item-row').forEach(row => {
        const id = row.dataset.itemId;
        const dateInput = row.querySelector('.draft-date');
        if (dateInput) {
            // Nur echte Änderungen speichern — beim Aufbau meldet das Feld einmal „geändert"
            // (sonst wurde bei jedem Öffnen jede Position unverändert neu gespeichert)
            let lastDate = dateInput.dataset.initial || '';
            attachUsDateInput(dateInput, {
                initial: dateInput.dataset.initial || '',
                showPreview: false,
                onChange: () => {
                    const v = parseUsDate(dateInput.value) || '';
                    if (v === lastDate) return;
                    lastDate = v;
                    scheduleItemSave(id, row);
                }
            });
        }
        row.querySelectorAll('input, select, textarea').forEach(input => {
            if (input.classList.contains('draft-date')) return;
            const handler = () => {
                // Von Hand geaenderter Betrag loest die EUR-Umrechnung ab (Badge + Notiz entfallen)
                if (input.classList.contains('draft-amount')) row.dataset.amountEdited = '1';
                scheduleItemSave(id, row);
            };
            input.addEventListener('change', handler);
            if (input.type === 'number' || input.type === 'text' || input.tagName === 'TEXTAREA') {
                input.addEventListener('input', handler);
            }
        });
        row.querySelector('.btn-row-delete')?.addEventListener('click', () => deleteItemRow(id));
        row.querySelector('.btn-receipt-add')?.addEventListener('click', () => triggerReceiptUpload(id));
        row.querySelector('.btn-fx-convert')?.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            openFxConverter(id, e.currentTarget);
        });
        row.querySelectorAll('.receipt-del').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                deleteReceipt(btn.dataset.receiptId);
            });
        });
        const dropZone = row.querySelector('.receipts-widget');
        if (dropZone) wireReceiptDropZone(dropZone, id);
    });

    $('#draftAddRow')?.addEventListener('click', addItemRow);
}

function fxBadgeHtml(item) {
    if (item.OriginalAmountEUR == null || item.ExchangeRate == null) return '';
    const rateDate = item.ExchangeRateDate ? ` (${escapeHtml(fmtDate(item.ExchangeRateDate) || item.ExchangeRateDate)})` : '';
    return `<div class="draft-fx-badge" title="Original EUR amount converted via ECB rate">€${parseFloat(item.OriginalAmountEUR).toFixed(2)} @ ${parseFloat(item.ExchangeRate).toFixed(4)}${rateDate}</div>`;
}

function buildItemRow(item) {
    const id = escapeHtml(String(item.id));
    const recs = getReceiptsForItem(item.id);

    // Eine Zeile je Position; die Spaltenköpfe stehen einmal darüber (.draft-items-head)
    return `
        <div class="draft-item-row" data-item-id="${id}">
            <div class="draft-cell draft-col-date">
                <input type="text" class="field-input draft-date" aria-label="Date" data-initial="${escapeHtml(String(item.Datum || ''))}">
            </div>
            <div class="draft-cell draft-col-vendor">
                <input type="text" class="field-input draft-vendor" aria-label="Vendor or payee" value="${escapeHtml(item.Vendor || '')}" placeholder="e.g., Amazon, GIA Music">
            </div>
            ${approver ? `<div class="draft-cell draft-col-budget">${budgetSelect(item.id, item.BudgetLineID)}</div>` : ''}
            <div class="draft-cell draft-amount-cell draft-col-amount">
                <span class="amount-field">
                    <span class="cur">$</span>
                    <input type="number" step="0.01" min="0" class="field-input draft-amount" aria-label="Amount" value="${(parseFloat(item.Betrag) || 0) > 0 ? escapeHtml(String(item.Betrag)) : ''}" placeholder="0.00">
                    <button type="button" class="btn-fx-convert" data-item-id="${id}" title="Convert EUR to USD using ECB rate" aria-label="Convert EUR to USD">€</button>
                </span>
                ${fxBadgeHtml(item)}
            </div>
            <div class="draft-cell draft-receipts-cell">
                <div class="receipts-widget">
                    <div class="receipts-chips">${renderReceiptChips(recs)}</div>
                    <button type="button" class="btn-receipt-add" data-item-id="${id}" title="Add receipt (PDF or image, max 8 MB)">+ Add</button>
                </div>
            </div>
            <div class="draft-cell draft-row-actions">
                <button type="button" class="budget-icon-btn is-delete btn-row-delete" title="Remove row" aria-label="Remove row">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <polyline points="3 6 5 6 21 6"></polyline>
                        <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
                    </svg>
                </button>
            </div>
        </div>
    `;
}

function renderReceiptChips(recs) {
    if (!recs.length) {
        return '<span class="receipts-empty">Drop files here</span>';
    }
    return recs.map(r => `
        <span class="receipt-chip" data-receipt-id="${escapeHtml(String(r.id))}" title="${escapeHtml(r.FileName || '')}">
            <a class="receipt-link" href="/api/reimbursement-receipts.php?action=download&id=${encodeURIComponent(r.id)}" target="_blank" rel="noopener">
                ${escapeHtml(truncateFileName(r.FileName || 'receipt'))}
            </a>
            <button type="button" class="receipt-del" data-receipt-id="${escapeHtml(String(r.id))}" title="Remove" aria-label="Remove receipt">&times;</button>
        </span>
    `).join('');
}

function truncateFileName(name, maxLen = 24) {
    if (name.length <= maxLen) return name;
    const ext = name.lastIndexOf('.');
    if (ext > 0 && name.length - ext < 8) {
        const head = name.slice(0, maxLen - (name.length - ext) - 1);
        return head + '…' + name.slice(ext);
    }
    return name.slice(0, maxLen - 1) + '…';
}

async function addItemRow() {
    if (!currentDraftId || addingRow) return;
    if (getItemsForDraft(currentDraftId).length >= CR_ITEM_ROWS) {
        notify.warning(`A check request has room for ${CR_ITEM_ROWS} items — please start a new draft for more.`);
        return;
    }
    addingRow = true;
    const btn = $('#draftAddRow');
    if (btn) btn.disabled = true;
    try {
        await flushPendingSaves();
        await apiJson('/api/db-proxy.php?table=ReimbursementDraftItems', {
            method: 'POST',
            body: { fields: { DraftID: parseInt(currentDraftId), Datum: parishToday(), Vendor: '', Betrag: 0 } }
        });
        await loadDrafts();
        renderEditorRows();
        updateEditorTotal();
        renderSidebar();
    } catch (err) {
        logger.error('[CheckRequests] addItemRow:', err);
        notify.error('Could not add row: ' + err.message);
        if (btn) btn.disabled = false;
    } finally {
        addingRow = false;
    }
}

async function deleteItemRow(itemId) {
    const recs = getReceiptsForItem(itemId);
    if (recs.length) {
        const ok = await confirmDialog({
            title: 'Remove Item',
            message: `Remove this item and its ${recs.length} receipt${recs.length === 1 ? '' : 's'}?`,
            confirmText: 'Remove',
            danger: true,
        });
        if (!ok) return;
    }
    cancelPendingSave(itemId);
    try {
        if (recs.length) {
            // Dateien mitloeschen — die FK-Kaskade raeumt nur die DB-Zeilen
            await apiJson('/api/reimbursement-receipts.php?action=delete_all', { method: 'POST', body: { draftItemId: parseInt(itemId) } });
        }
        await apiJson(`/api/db-proxy.php?table=ReimbursementDraftItems&id=${encodeURIComponent(itemId)}`, { method: 'DELETE' });
    } catch (err) {
        logger.error('[CheckRequests] deleteItemRow:', err);
        notify.error('Could not delete row: ' + err.message);
    }
    await loadDrafts();
    renderEditorRows();
    updateEditorTotal();
    renderSidebar();
}

function collectRowFields(rowEl) {
    return {
        Datum: parseUsDate(rowEl.querySelector('.draft-date')?.value) || null,
        Vendor: rowEl.querySelector('.draft-vendor')?.value?.trim() || null,
        Betrag: roundMoney(parseFloat(rowEl.querySelector('.draft-amount')?.value) || 0),
        ...(rowEl.querySelector('.crq-budget') ? { BudgetLineID: parseInt(rowEl.querySelector('.crq-budget').value, 10) || null } : {}),
    };
}

// ============================================================
// SPEICHERN (je Position eigener Debounce, flushPendingSaves vor Wechsel/Finalize/Schliessen)
// ============================================================

function scheduleItemSave(itemId, rowEl) {
    const key = String(itemId);
    const prev = pendingItemSaves.get(key);
    if (prev) clearTimeout(prev.timer);
    const timer = setTimeout(() => { runItemSave(key).catch(() => { /* gemeldet */ }); }, 500);
    pendingItemSaves.set(key, { timer, row: rowEl });
    updateEditorTotalLocal();
}

function cancelPendingSave(itemId) {
    const key = String(itemId);
    const p = pendingItemSaves.get(key);
    if (p) clearTimeout(p.timer);
    pendingItemSaves.delete(key);
}

function cancelPendingSavesForDraft(draftId) {
    getItemsForDraft(draftId).forEach(it => cancelPendingSave(it.id));
    clearTimeout(metaSaveTimer);
    metaDirty = false;
}

function runItemSave(key) {
    const p = pendingItemSaves.get(key);
    if (!p) return Promise.resolve();
    clearTimeout(p.timer);
    pendingItemSaves.delete(key);
    const promise = saveItemFields(key, p.row).finally(() => inflightSaves.delete(promise));
    inflightSaves.add(promise);
    return promise;
}

/**
 * Alle ausstehenden Aenderungen sofort speichern und abwarten (Titel/Notizen eingeschlossen).
 * @returns {Promise<boolean>} false, wenn mindestens ein Speichervorgang gescheitert ist (bereits gemeldet)
 */
async function flushPendingSaves() {
    const keys = [...pendingItemSaves.keys()];
    keys.forEach(runItemSave);
    if (metaDirty) {
        clearTimeout(metaSaveTimer);
        const mp = saveDraftMeta().finally(() => inflightSaves.delete(mp));
        inflightSaves.add(mp);
    }
    const results = await Promise.allSettled([...inflightSaves]);
    return results.every(r => r.status === 'fulfilled');
}

async function saveItemFields(itemId, rowEl) {
    const fields = collectRowFields(rowEl);
    const idx = draftItems.findIndex(it => String(it.id) === String(itemId));
    const stored = idx !== -1 ? draftItems[idx] : null;
    // Nur offene eigene Entwürfe speichern (nach Einreichen/Genehmigen ist die Position gesperrt)
    if (stored && !drafts.some(d => String(d.id) === String(stored.DraftID))) return;

    // Betrag von Hand geaendert, nachdem umgerechnet wurde → EUR-Spur verwerfen
    const clearFx = rowEl.dataset.amountEdited === '1' && stored?.OriginalAmountEUR != null
        && roundMoney(parseFloat(stored.Betrag) || 0) !== fields.Betrag;
    if (clearFx) Object.assign(fields, { OriginalAmountEUR: null, ExchangeRate: null, ExchangeRateDate: null });

    try {
        await apiJson(`/api/db-proxy.php?table=ReimbursementDraftItems&id=${encodeURIComponent(itemId)}`, {
            method: 'PUT', body: { fields }
        });
        delete rowEl.dataset.amountEdited;
        if (idx !== -1) draftItems[idx] = { ...draftItems[idx], ...fields };
        if (clearFx) rowEl.querySelector('.draft-fx-badge')?.remove();
        renderSidebar();
    } catch (err) {
        logger.error('[CheckRequests] saveItemFields:', err);
        notify.error('Save failed: ' + err.message);
        throw err;
    }
}

// ============================================================
// RECEIPT UPLOAD
// ============================================================

const RECEIPT_ACCEPT_MIMES = /^application\/pdf$|^image\//;
const RECEIPT_ACCEPT_EXT = /\.(pdf|jpg|jpeg|png|webp|gif)$/i;

/** Nur erlaubte Typen und Groessen hochladen; Abgelehnte sammeln und melden. */
function filterReceiptFiles(fileList) {
    const files = [];
    const wrongType = [], tooBig = [];
    for (const f of Array.from(fileList || [])) {
        if (!(RECEIPT_ACCEPT_MIMES.test(f.type) || RECEIPT_ACCEPT_EXT.test(f.name))) wrongType.push(f.name);
        else if (f.size > MAX_RECEIPT_BYTES) tooBig.push(f.name);
        else files.push(f);
    }
    if (wrongType.length) notify.warning(`Skipped (only PDF or images): ${wrongType.join(', ')}`);
    if (tooBig.length) notify.warning(`Skipped (larger than 8 MB): ${tooBig.join(', ')}`);
    return files;
}

async function uploadReceiptFiles(itemId, fileList) {
    const files = filterReceiptFiles(fileList);
    if (!files.length) return;
    for (const file of files) {
        await uploadReceipt(itemId, file);
    }
    await loadDrafts();
    renderEditorRows();
    renderSidebar();
}

function wireReceiptDropZone(zone, itemId) {
    // dragenter/leave nutzt einen Counter um Flicker bei Child-Elementen zu vermeiden
    let dragDepth = 0;

    zone.addEventListener('dragenter', (e) => {
        if (!e.dataTransfer?.types?.includes('Files')) return;
        e.preventDefault();
        dragDepth++;
        zone.classList.add('is-drag-over');
    });
    zone.addEventListener('dragover', (e) => {
        if (!e.dataTransfer?.types?.includes('Files')) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
    });
    zone.addEventListener('dragleave', () => {
        dragDepth = Math.max(0, dragDepth - 1);
        if (dragDepth === 0) zone.classList.remove('is-drag-over');
    });
    zone.addEventListener('drop', async (e) => {
        if (!e.dataTransfer?.types?.includes('Files')) return;
        e.preventDefault();
        dragDepth = 0;
        zone.classList.remove('is-drag-over');
        await uploadReceiptFiles(itemId, e.dataTransfer.files);
    });
}

function triggerReceiptUpload(itemId) {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.pdf,.jpg,.jpeg,.png,.webp,.gif,application/pdf,image/*';
    input.multiple = true;
    input.hidden = true;
    document.body.appendChild(input);

    input.addEventListener('change', async () => {
        const files = input.files;
        input.remove();
        if (!files?.length) return;
        await uploadReceiptFiles(itemId, files);
    });
    input.click();
}

async function uploadReceipt(itemId, file) {
    const fd = new FormData();
    fd.append('file', file);
    fd.append('draftItemId', String(itemId));

    try {
        const res = await fetch('/api/reimbursement-receipts.php?action=upload', {
            method: 'POST',
            credentials: 'same-origin',
            body: fd,
        });
        // Bei zu grossen Requests liefert der Webserver eine HTML-Fehlerseite (413) statt JSON
        const text = await res.text();
        let json = null;
        try { json = text ? JSON.parse(text) : null; } catch { json = null; }
        if (!res.ok || json?.status !== 'success') {
            const msg = json?.message
                || (res.status === 413 ? 'file is too large (max 8 MB)' : `server error (HTTP ${res.status})`);
            throw new Error(msg);
        }
        notify.success(`Uploaded: ${file.name}`);
    } catch (err) {
        logger.error('[CheckRequests] uploadReceipt:', err);
        notify.error(`Upload failed: ${file.name} — ${err.message}`);
    }
}

async function deleteReceipt(receiptId) {
    const ok = await confirmDialog({
        title: 'Remove Receipt',
        message: 'Remove this receipt from the draft?',
        confirmText: 'Remove',
        danger: true,
    });
    if (!ok) return;
    try {
        await apiJson('/api/reimbursement-receipts.php?action=delete', {
            method: 'POST', body: { receiptId: parseInt(receiptId) }
        });
        notify.success('Receipt removed');
    } catch (err) {
        logger.error('[CheckRequests] deleteReceipt:', err);
        notify.error('Could not remove receipt: ' + err.message);
    }
    await loadDrafts();
    renderEditorRows();
    renderSidebar();
}

// ============================================================
// TOTAL DISPLAY
// ============================================================

function updateEditorTotalLocal() {
    let total = 0;
    $$('#draftEditItemsContainer .draft-amount').forEach(inp => {
        total += parseFloat(inp.value) || 0;
    });
    const el = $('#draftEditTotal');
    if (el) el.textContent = formatMoney(total);
}

function updateEditorTotal() {
    const total = currentDraftId ? getDraftTotal(currentDraftId) : 0;
    const el = $('#draftEditTotal');
    if (el) el.textContent = formatMoney(total);
}

// ============================================================
// EUR → USD CONVERTER (Frankfurter API, ECB-Kurse)
// ============================================================

const FX_RATE_CACHE = new Map(); // key: 'YYYY-MM-DD' → { rate, date }
let activeFxPopover = null;
let offFxEscape = null;

async function fetchEurUsdRate(isoDate) {
    // Frankfurter rollt fehlende Tage (Wochenende/Feiertag) auf den letzten Werktag.
    if (FX_RATE_CACHE.has(isoDate)) return FX_RATE_CACHE.get(isoDate);

    const endpoint = isoDate
        ? `https://api.frankfurter.dev/v1/${isoDate}?base=EUR&symbols=USD`
        : `https://api.frankfurter.dev/v1/latest?base=EUR&symbols=USD`;

    const res = await fetch(endpoint);
    if (!res.ok) throw new Error(`Rate lookup failed (HTTP ${res.status})`);
    const json = await res.json();
    const rate = json?.rates?.USD;
    if (!rate || !isFinite(rate)) throw new Error('No USD rate in response');
    const result = { rate, date: json.date || isoDate };
    FX_RATE_CACHE.set(isoDate, result);
    return result;
}

function closeFxPopover() {
    if (!activeFxPopover) return;
    activeFxPopover.remove();
    activeFxPopover = null;
    document.removeEventListener('click', onFxOutsideClick, true);
    offFxEscape?.();
    offFxEscape = null;
}

function onFxOutsideClick(e) {
    if (!activeFxPopover) return;
    if (activeFxPopover.contains(e.target)) return;
    if (e.target.closest('.btn-fx-convert')) return;
    // Kalender-Popup des US-Date-Inputs hängt getrennt am Body — Tag-Klicks
    // dürfen den FX-Popover nicht schließen (Capture-Phase feuert vor onPick).
    if (e.target.closest('.us-cal-popup')) return;
    closeFxPopover();
}

function openFxConverter(itemId, anchorEl) {
    closeFxPopover();

    const row = anchorEl.closest('.draft-item-row');
    const dateInput = row?.querySelector('.draft-date');
    const amountInput = row?.querySelector('.draft-amount');
    const rowDate = parseUsDate(dateInput?.value || '') || '';

    const pop = document.createElement('div');
    pop.className = 'fx-popover';
    pop.innerHTML = `
        <div class="fx-popover-head">
            <strong>EUR → USD</strong>
            <button type="button" class="fx-popover-close" title="Close" aria-label="Close">&times;</button>
        </div>
        <div class="fx-popover-body">
            <label class="fx-label">Receipt date
                <input type="text" class="field-input fx-date">
            </label>
            <label class="fx-label">Amount in EUR
                <input type="number" step="0.01" min="0" class="field-input fx-eur" placeholder="0.00">
            </label>
            <div class="fx-result">
                <span class="fx-result-rate">Rate: —</span>
                <span class="fx-result-usd">USD —</span>
            </div>
        </div>
        <div class="fx-popover-foot">
            <button type="button" class="btn btn-secondary fx-cancel">Cancel</button>
            <button type="button" class="btn btn-primary fx-apply" disabled>Apply</button>
        </div>
    `;
    document.body.appendChild(pop);
    activeFxPopover = pop;

    // Position unter dem Anchor (mit Viewport-Korrektur)
    const rect = anchorEl.getBoundingClientRect();
    pop.style.position = 'fixed';
    pop.style.top = `${rect.bottom + 4}px`;
    pop.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - 320))}px`;

    const dateEl = pop.querySelector('.fx-date');
    const eurEl = pop.querySelector('.fx-eur');
    const rateEl = pop.querySelector('.fx-result-rate');
    const usdEl = pop.querySelector('.fx-result-usd');
    const applyBtn = pop.querySelector('.fx-apply');

    const fxDateCtrl = attachUsDateInput(dateEl, {
        initial: rowDate || '',
        onChange: () => refresh()
    });

    let currentRate = null;
    let currentRateDate = null;
    let lookupSeq = 0;

    async function refresh() {
        const iso = fxDateCtrl?.getValue();
        const eur = parseFloat(eurEl.value);
        applyBtn.disabled = true;
        usdEl.textContent = 'USD —';

        if (!iso) {
            rateEl.textContent = 'Pick a date';
            return;
        }
        rateEl.textContent = 'Loading…';
        const seq = ++lookupSeq;
        try {
            const { rate, date } = await fetchEurUsdRate(iso);
            if (seq !== lookupSeq) return; // outdated response
            currentRate = rate;
            currentRateDate = date;
            const noteSuffix = date !== iso ? ' (last weekday)' : '';
            rateEl.textContent = `Rate: ${rate.toFixed(4)} · ${fmtDate(date) || date}${noteSuffix}`;
            if (eur > 0) {
                usdEl.textContent = `USD ${(eur * rate).toFixed(2)}`;
                applyBtn.disabled = false;
            }
        } catch (err) {
            if (seq !== lookupSeq) return;
            logger.error('[CheckRequests] FX lookup failed:', err);
            rateEl.textContent = 'Lookup failed';
            currentRate = null;
        }
    }

    eurEl.addEventListener('input', refresh);
    pop.querySelector('.fx-popover-close').addEventListener('click', closeFxPopover);
    pop.querySelector('.fx-cancel').addEventListener('click', closeFxPopover);

    applyBtn.addEventListener('click', async () => {
        const eur = parseFloat(eurEl.value);
        if (!(eur > 0) || !currentRate || !row) return;
        const usd = roundMoney(eur * currentRate);
        applyBtn.disabled = true;

        // Betrag (und ggf. Datum) in die Zeile schreiben — OHNE input-Event, sonst gilt der
        // Betrag als „von Hand geaendert" und die EUR-Spur wuerde gleich wieder verworfen.
        if (amountInput) amountInput.value = usd.toFixed(2);
        const fxIso = fxDateCtrl?.getValue();
        if (dateInput && !parseUsDate(dateInput.value) && fxIso) dateInput.value = formatUsDate(fxIso);
        delete row.dataset.amountEdited;
        cancelPendingSave(itemId);   // alles in EINEM Speichervorgang unten

        const fields = {
            ...collectRowFields(row),
            OriginalAmountEUR: roundMoney(eur),
            ExchangeRate: currentRate,
            ExchangeRateDate: currentRateDate,
        };
        try {
            await apiJson(`/api/db-proxy.php?table=ReimbursementDraftItems&id=${encodeURIComponent(itemId)}`, {
                method: 'PUT', body: { fields }
            });
            const idx = draftItems.findIndex(it => String(it.id) === String(itemId));
            if (idx !== -1) draftItems[idx] = { ...draftItems[idx], ...fields };
            notify.success(`Converted: €${eur.toFixed(2)} → $${usd.toFixed(2)}`);
        } catch (err) {
            logger.error('[CheckRequests] FX save failed:', err);
            notify.error('Could not save the conversion: ' + err.message);
            await loadDrafts();
        }

        closeFxPopover();
        // Zeile neu rendern um den Badge zu zeigen
        renderEditorRows();
        updateEditorTotal();
        renderSidebar();
    });

    // Outside-Click schliesst; ESC ueber den zentralen Stack — schliesst NUR das Popover,
    // nicht den Reimbursement-Hub darunter.
    setTimeout(() => document.addEventListener('click', onFxOutsideClick, true), 0);
    offFxEscape = bindEscapeClose(pop, closeFxPopover);

    eurEl.focus();
}

// ============================================================
// PDF MERGE (pdf-lib)
// ============================================================

/** @returns {{ bytes: Uint8Array, skipped: string[] }} — skipped: Belege, die nicht ins PDF passten */
async function mergePdfWithReceipts(formBytes, receiptList) {
    await loadScriptOnce(PDF_LIB_URL);
    const { PDFDocument } = window.PDFLib;

    const merged = await PDFDocument.load(formBytes);
    const skipped = [];

    // Letter portrait in points (1pt = 1/72in, letter = 8.5x11 in)
    const LETTER_WIDTH = 612;
    const LETTER_HEIGHT = 792;
    const MARGIN = 36; // 0.5"

    for (const rec of receiptList) {
        const name = rec.FileName || `receipt #${rec.id}`;
        try {
            const bytes = await fetchReceiptBytes(rec.id);
            const mime = (rec.MimeType || '').toLowerCase();

            if (mime === 'application/pdf') {
                const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
                const pages = await merged.copyPages(src, src.getPageIndices());
                pages.forEach(p => merged.addPage(p));
            } else if (mime === 'image/jpeg' || mime === 'image/jpg') {
                const img = await merged.embedJpg(bytes);
                addImagePage(merged, img, LETTER_WIDTH, LETTER_HEIGHT, MARGIN);
            } else if (mime === 'image/png') {
                const img = await merged.embedPng(bytes);
                addImagePage(merged, img, LETTER_WIDTH, LETTER_HEIGHT, MARGIN);
            } else if (mime === 'image/webp' || mime === 'image/gif') {
                // pdf-lib unterstuetzt nur JPG/PNG nativ — konvertiere via Canvas zu PNG.
                const pngBytes = await imageToPngBytes(bytes, mime);
                const img = await merged.embedPng(pngBytes);
                addImagePage(merged, img, LETTER_WIDTH, LETTER_HEIGHT, MARGIN);
            } else {
                logger.warn('[CheckRequests] Skipping receipt with unsupported MIME:', mime, name);
                skipped.push(name);
            }
        } catch (err) {
            // Weitermachen — ein fehlerhafter Beleg soll nicht den ganzen Antrag blockieren, wird aber gemeldet
            logger.error('[CheckRequests] Receipt merge failed for', name, err);
            skipped.push(name);
        }
    }

    return { bytes: await merged.save(), skipped };
}

async function fetchReceiptBytes(receiptId) {
    const res = await fetch(`/api/reimbursement-receipts.php?action=download&id=${encodeURIComponent(receiptId)}`, {
        credentials: 'same-origin'
    });
    if (!res.ok) throw new Error(`Receipt download failed (HTTP ${res.status})`);
    return new Uint8Array(await res.arrayBuffer());
}

function addImagePage(pdfDoc, image, pageWidth, pageHeight, margin) {
    const page = pdfDoc.addPage([pageWidth, pageHeight]);
    const availW = pageWidth - 2 * margin;
    const availH = pageHeight - 2 * margin;
    const scale = Math.min(availW / image.width, availH / image.height, 1);
    const w = image.width * scale;
    const h = image.height * scale;
    const x = (pageWidth - w) / 2;
    const y = (pageHeight - h) / 2;
    page.drawImage(image, { x, y, width: w, height: h });
}

async function imageToPngBytes(bytes, mime) {
    const blob = new Blob([bytes], { type: mime });
    const bmp = await createImageBitmap(blob);
    const canvas = document.createElement('canvas');
    canvas.width = bmp.width;
    canvas.height = bmp.height;
    canvas.getContext('2d').drawImage(bmp, 0, 0);
    return new Promise((resolve, reject) => {
        canvas.toBlob(b => {
            if (!b) { reject(new Error('Image conversion failed')); return; }
            b.arrayBuffer().then(ab => resolve(new Uint8Array(ab)), reject);
        }, 'image/png');
    });
}
