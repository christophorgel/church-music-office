/**
 * /mobile/modules/timesheet.js — Timesheets und Check Requests in der Handy-App (seit 04.11.2026)
 *
 * Gleiche API wie das Desktop-Modul (api/timesheets.php), aber als Karten statt Tabelle:
 * Mitarbeiter sehen ihren Zettel, ändern/ergänzen Einträge und unterschreiben mit dem Finger.
 * Admins sehen zusätzlich alle Zettel des Zeitraums, geben zurück und genehmigen.
 * PDFs, Versand an die Buchhaltung und Abschluss des Zeitraums bleiben am Computer.
 * Alle Regeln (wer was darf, Unterschrift ↔ Inhalt) prüft der Server.
 */

import { esc, showToast } from '/mobile/app.js';
import { SignaturePad } from '/src/components/SignaturePad.js';
import { attachSignatureUpload } from '/src/components/signature-image.js';
import { formatDay, formatClock } from '/src/core/parish-time.js';

const API = '/api/timesheets.php';
const VIEW_KEY = 'm_timesheet_view';

const S = {
  root: null,
  boot: null,       // bootstrap: isAdmin, userId, codes, methods, today …
  view: 'mine',     // all | mine
  nav: null,        // { period, prevDate, nextDate, today, deadlineTime }
  sheetId: null,
  full: null,       // Antwort von action=sheet
  fromAll: false,   // Zettel aus der Liste aller geöffnet
  history: null,
};

// ─── API ─────────────────────────────────────────────────────
async function api(action, params = {}) {
  const res = await fetch(`${API}?${new URLSearchParams({ action, ...params })}`, { credentials: 'same-origin' });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.success === false) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

async function post(action, body = {}) {
  // X-CSRF-Token setzt der fetch-Patch in /mobile/app.js
  const res = await fetch(API, {
    method: 'POST', credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, ...body }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.success === false) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

// ─── Format ──────────────────────────────────────────────────
const fmtMoney = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
function money(v) { return v === null || v === undefined || v === '' ? '—' : fmtMoney.format(Number(v)); }
function hours(n) { return n === null || n === undefined || n === '' ? '' : String(Math.round(Number(n) * 100) / 100); }
function day(iso, opts = { weekday: 'short', month: 'short', day: 'numeric' }) { return iso ? formatDay(String(iso).slice(0, 10), opts) : ''; }
function clock(t) { return t ? (formatClock(String(t).slice(0, 5)) || t) : ''; }
function dateTime(dt) {
  if (!dt) return '';
  const s = String(dt);
  const t = clock(s.slice(11, 16));
  return `${day(s, { month: 'short', day: 'numeric' })}${t ? `, ${t}` : ''}`;
}
function periodLabel(p) { return `${day(p.StartDate, { month: 'short', day: 'numeric' })} – ${day(p.EndDate, { month: 'short', day: 'numeric' })}`; }
function methodLabel(m) { return S.boot?.methods?.[m]?.label || m || '—'; }

function codes() { return S.full?.codes || S.boot?.codes || []; }
function codeOf(code) { return codes().find(c => c.Code === code); }
function codeLabel(code) { const c = codeOf(code); return c ? c.Label : String(code ?? ''); }
/** Satz der Person für einen Code: { rate, type } (persönlich vor Standard). */
function codeRate(code) {
  const r = S.full?.rates?.[code];
  if (r) return { rate: r.rate ?? null, type: r.type || 'event' };
  const c = codeOf(code);
  return { rate: c?.Rate ?? null, type: c?.RateType || 'event' };
}
function rateText(rate, type) { return rate === null || rate === undefined || rate === '' ? '—' : money(rate) + (type === 'hour' ? '/hr' : ''); }
function amountText(rate, type, hrs) {
  if (rate === null || rate === undefined || rate === '') return '—';
  if (type === 'hour') return hrs === null || hrs === undefined || hrs === '' ? '—' : money(Math.round(Number(rate) * Number(hrs) * 100) / 100);
  return money(rate);
}

const STATUS_TEXT = {
  timesheet: { draft: 'Waiting for employee', submitted: 'Signed by employee', returned: 'Returned', approved: 'Approved' },
  check_request: { draft: 'Ready to approve', submitted: 'Ready to approve', returned: 'Returned', approved: 'Approved' },
};
const STATUS_BADGE = { draft: 'neutral', submitted: 'info', returned: 'warning', approved: 'success' };

function statusBadge(s) {
  let t = STATUS_TEXT[s.Kind]?.[s.Status] || s.Status;
  if (s.Kind === 'timesheet' && s.Status === 'approved' && !s.EmployeeSignedAt) t = 'Approved · not signed';
  if (s.Kind === 'check_request' && s.Status === 'submitted' && s.RequesterName) t = `Requested by ${s.RequesterName}`;
  if (s.Kind === 'check_request' && s.Status === 'draft' && s.WaitingFor) t = `Waiting for ${s.WaitingFor}`;
  return `<span class="m-badge m-badge-${STATUS_BADGE[s.Status] || 'neutral'}">${esc(t)}</span>`;
}

// ─── Einstieg ────────────────────────────────────────────────
export async function render(container) {
  S.root = container;
  S.sheetId = null; S.full = null; S.fromAll = false;
  container.innerHTML = '<div class="m-center"><div class="m-spinner-sm"></div></div>';
  try {
    S.boot = await api('bootstrap');
  } catch (e) {
    container.innerHTML = `<div class="m-error">${esc(e.message)}</div>`;
    return;
  }
  let saved = null;
  try { saved = localStorage.getItem(VIEW_KEY); } catch { /* privat */ }
  S.view = S.boot.isAdmin ? (saved === 'mine' ? 'mine' : 'all') : 'mine';
  container.onclick = onClick;
  await loadPeriod(S.boot.startDate || S.boot.today);
}

async function loadPeriod(date) {
  try {
    S.nav = await api('period', { date });
    S.sheetId = null; S.full = null; S.fromAll = false;
    await draw();
  } catch (e) { showToast(e.message, 'error'); }
}

function shell(body) {
  const p = S.nav?.period;
  const meta = [];
  if (p) {
    if (p.Status === 'closed') meta.push(p.SentAt ? `Sent ${dateTime(p.SentAt)}` : 'Closed');
    else if (p.Deadline) meta.push(`Due ${day(p.Deadline)}`);
    if (S.nav.today >= p.StartDate && S.nav.today <= p.EndDate) meta.push('current');
  }
  const tabs = S.boot.isAdmin && !S.sheetId ? `
    <div class="m-ts-seg">
      <button type="button" data-x="view" data-view="all" class="${S.view === 'all' ? 'is-on' : ''}">All timesheets</button>
      <button type="button" data-x="view" data-view="mine" class="${S.view === 'mine' ? 'is-on' : ''}">Mine</button>
    </div>` : '';
  return `
    <div class="m-ts-period">
      <button type="button" class="m-ts-nav" data-x="prev" aria-label="Previous pay period">‹</button>
      <div class="m-ts-period-mid">
        <div class="m-ts-period-dates">${p ? esc(periodLabel(p)) : ''}<span class="m-ts-year">${p ? esc(String(p.EndDate).slice(0, 4)) : ''}</span></div>
        <div class="m-ts-period-meta">${esc(meta.join(' · '))}</div>
      </div>
      <button type="button" class="m-ts-nav" data-x="next" aria-label="Next pay period">›</button>
    </div>
    ${tabs}
    <div class="m-ts-body">${body}</div>`;
}

async function draw() {
  const root = S.root;
  if (!root) return;
  try {
    if (S.sheetId) return await drawSheet();
    if (S.view === 'all' && S.boot.isAdmin) return await drawAll();
    return await drawMine();
  } catch (e) {
    root.innerHTML = shell(`<div class="m-error">${esc(e.message)}</div>`);
  }
}

function loading() { S.root.innerHTML = shell('<div class="m-center"><div class="m-spinner-sm"></div></div>'); }

// ─── Alle Zettel (Admin) ─────────────────────────────────────
let overview = null;

function isApprovable(s) {
  if (s.Status === 'approved' || !s.counts.lines) return false;
  if (s.Kind === 'timesheet') return s.Status === 'submitted' && s.employeeSignatureValid;
  return ['draft', 'submitted'].includes(s.Status) && !s.amountMissing && !s.WaitingFor;
}

async function drawAll() {
  loading();
  overview = await api('overview', { periodId: S.nav.period.id });
  S.nav.period = overview.period;
  const sheets = overview.sheets;
  const open = overview.period.Status === 'open';
  const approvable = sheets.filter(isApprovable);
  const count = (st) => sheets.filter(s => s.Status === st).length;
  const cards = sheets.map(s => {
    const c = s.counts;
    const chips = [c.added ? `<span class="m-ts-chip is-added">+${c.added}</span>` : '',
                   c.deleted ? `<span class="m-ts-chip is-deleted">−${c.deleted}</span>` : '',
                   c.changed ? `<span class="m-ts-chip is-changed">~${c.changed}</span>` : ''].join('');
    const warn = s.Status === 'submitted' && !s.employeeSignatureValid ? ' <span class="m-ts-warn" title="Changed after signing">⚠</span>' : '';
    return `<button type="button" class="m-ts-person" data-open="${s.id}">
        <div class="m-ts-person-top"><strong>${esc(s.PersonName)}</strong><span class="m-ts-amt">${money(s.amount)}${s.amountMissing ? ' <span class="m-ts-warn">⚠</span>' : ''}</span></div>
        <div class="m-ts-person-sub">${s.Kind === 'check_request' ? 'Check request' : 'Timesheet'} · ${esc(methodLabel(s.PayMethod))} · ${c.lines} ${c.lines === 1 ? 'entry' : 'entries'}</div>
        <div class="m-ts-person-foot">${statusBadge(s)}${warn}${chips}</div>
      </button>`;
  }).join('');
  S.root.innerHTML = shell(`
    ${open ? '' : '<div class="m-ts-notice is-info">This pay period is closed. Nothing can be changed.</div>'}
    <div class="m-ts-stats">${sheets.length} forms · ${count('draft')} open · ${count('submitted')} signed · ${count('returned')} returned · ${count('approved')} approved</div>
    ${open && approvable.length ? `<button type="button" class="m-btn m-btn-primary m-btn-full m-ts-gap" data-x="approve-all">Approve &amp; sign (${approvable.length})</button>` : ''}
    ${cards || '<div class="m-empty"><p>No timesheets or check requests in this pay period yet.</p></div>'}
    <p class="m-ts-hint">PDFs, sending to accounting and closing the pay period are on the computer.</p>`);
}

async function approveAll() {
  const ids = (overview?.sheets || []).filter(isApprovable).map(s => s.id);
  if (!ids.length) return;
  const sig = await signatureDialog({ title: `Approve ${ids.length} ${ids.length === 1 ? 'form' : 'forms'}`, intro: 'Your signature goes on every one of them as supervisor approval.', confirmText: 'Approve & sign' });
  if (!sig) return;
  try {
    const res = await post('approve', { sheetIds: ids, signature: sig });
    const skipped = Object.values(res.skipped || {});
    showToast(`${res.approved.length} approved${skipped.length ? `, ${skipped.length} not` : ''}`, skipped.length ? 'warn' : 'ok');
    await draw();
  } catch (e) { showToast(e.message, 'error'); }
}

// ─── Mein Zettel ─────────────────────────────────────────────
async function drawMine() {
  loading();
  const d = await api('mine', { periodId: S.nav.period.id });
  S.nav.period = d.period;
  S.history = d.history;
  if (d.sheets.length === 1) {
    S.sheetId = d.sheets[0].id;
    S.fromAll = false;
    return drawSheet();
  }
  const list = d.sheets.map(s => `<button type="button" class="m-ts-person" data-open="${s.id}">
      <div class="m-ts-person-top"><strong>${s.Kind === 'check_request' ? 'Check request' : 'Timesheet'}</strong><span>${s.counts.lines} entries</span></div>
      <div class="m-ts-person-foot">${statusBadge(s)}</div></button>`).join('');
  S.root.innerHTML = shell(`
    ${list || `<div class="m-empty"><div class="m-empty-icon">🧾</div><p>${d.canStart
      ? 'You have no timesheet for this pay period yet. Start one if you worked (for example office hours).'
      : 'Nothing to fill in for this pay period.'}</p>
      ${d.canStart ? '<button type="button" class="m-btn m-btn-primary m-ts-gap" data-x="start-mine">Start my timesheet</button>' : ''}</div>`}
    ${historyHtml()}`);
}

function historyHtml() {
  if (!S.history?.length) return '';
  return `<div class="m-section-header"><span class="m-section-title">Recent timesheets</span></div>
    ${S.history.map(h => {
      const cur = S.full && String(S.full.sheet.id) === String(h.id) ? S.full.sheet : h;
      return `<button type="button" class="m-ts-hist" data-goto="${esc(h.StartDate)}"><span>${esc(periodLabel(h))}</span>${statusBadge(cur)}</button>`;
    }).join('')}`;
}

// ─── Zettel ──────────────────────────────────────────────────
async function drawSheet() {
  if (!S.full || String(S.full.sheet.id) !== String(S.sheetId)) {
    loading();
    S.full = await api('sheet', { id: S.sheetId });
  }
  const { sheet, lines, summary } = S.full;
  const admin = S.boot.isAdmin;
  const isCR = sheet.Kind === 'check_request';
  const canEdit = !!sheet.canEdit;
  const periodOpen = sheet.PeriodStatus === 'open';
  const active = lines.filter(l => !Number(l.Deleted));
  const totalHours = active.reduce((a, l) => a + Number(l.Hours || 0), 0);
  const totalAmount = active.reduce((a, l) => a + Number(l.Amount || 0), 0);

  const notices = [];
  if (sheet.Status === 'returned' && sheet.ReturnNote) notices.push(`<div class="m-ts-notice is-warn"><strong>Returned by the music director:</strong> ${esc(sheet.ReturnNote)}</div>`);
  if (sheet.Status === 'submitted' && !sheet.employeeSignatureValid) notices.push('<div class="m-ts-notice is-error">This timesheet changed after it was signed. The signature is no longer valid.</div>');
  if (sheet.Status === 'approved' && !sheet.supervisorSignatureValid) notices.push('<div class="m-ts-notice is-error">This form changed after it was approved. The approval is no longer valid.</div>');
  if (!periodOpen) notices.push('<div class="m-ts-notice is-info">This pay period is closed. Nothing can be changed.</div>');
  if (!isCR && sheet.isOwner && !admin && sheet.deadlinePassed && sheet.Status === 'draft' && periodOpen) notices.push('<div class="m-ts-notice is-warn">The deadline has passed, so this timesheet is locked. Please contact the music director if something needs to change.</div>');
  if (!isCR && sheet.isOwner && canEdit) notices.push('<div class="m-ts-notice is-info">Filled in from the schedule. Check the times, tap an entry to correct it, add what is missing, then sign.</div>');

  const lineCards = lines.map(l => lineCard(l, { admin, canEdit })).join('');

  const order = codes().map(c => c.Code);
  const ord = (c) => { const i = order.indexOf(c); return i < 0 ? 999 : i; };
  const sumRows = Object.entries(summary || {}).sort(([a], [b]) => ord(a) - ord(b)).map(([code, s]) => {
    const c = codeOf(code);
    const r = [...new Set(active.filter(l => l.Code === code).map(l => rateText(l.Rate, l.RateType)))].join(' / ') || rateText(codeRate(code).rate, codeRate(code).type);
    return `<div class="m-ts-sum${s.count ? '' : ' is-unused'}">
        <div class="m-ts-sum-l"><strong>${esc(c?.Label || code)}</strong><small>${esc(c?.PayrollCode || 'code pending')} · ${esc(r)}</small></div>
        <div class="m-ts-sum-r"><strong>${money(s.amount)}</strong><small>${s.count} · ${hours(s.hours) || 0} h</small></div>
      </div>`;
  }).join('');

  const sigBox = (label, img, when, valid) => `
    <div class="m-ts-sig"><div class="m-ts-sig-label">${esc(label)}</div>
      <div class="m-ts-sig-img">${img ? `<img src="${esc(img)}" alt="">` : `<span>${valid === false ? 'Not valid anymore' : 'Not signed'}</span>`}</div>
      <div class="m-ts-sig-date">${when && img ? esc(dateTime(when)) : ''}</div></div>`;

  const actions = [];
  if (!isCR && sheet.isOwner && canEdit && ['draft', 'returned'].includes(sheet.Status)) actions.push('<button type="button" class="m-btn m-btn-primary m-btn-full" data-x="submit">✍︎ Sign &amp; submit</button>');
  if (!isCR && sheet.isOwner && sheet.Status === 'submitted' && periodOpen && !sheet.deadlinePassed) actions.push('<button type="button" class="m-btn m-btn-secondary m-btn-full" data-x="withdraw">Withdraw</button>');
  if (admin && periodOpen) {
    if ((!isCR && sheet.Status === 'submitted') || (isCR && ['draft', 'submitted'].includes(sheet.Status))) actions.push('<button type="button" class="m-btn m-btn-primary m-btn-full" data-x="approve">Approve &amp; sign</button>');
    if (!isCR && ['draft', 'returned'].includes(sheet.Status) && active.length) actions.push('<button type="button" class="m-btn m-btn-secondary m-btn-full" data-x="approve-unsigned">Approve without employee signature</button>');
    if (!isCR && (['submitted', 'approved'].includes(sheet.Status) || (sheet.Status === 'draft' && sheet.deadlinePassed))) actions.push('<button type="button" class="m-btn m-btn-secondary m-btn-full" data-x="return">Return to employee</button>');
    if (sheet.Status === 'approved') actions.push('<button type="button" class="m-btn m-btn-secondary m-btn-full" data-x="unapprove">Undo approval</button>');
  }

  S.root.innerHTML = shell(`
    ${S.fromAll ? '<button type="button" class="m-ts-back" data-x="back">‹ All timesheets</button>' : ''}
    <div class="m-ts-head">
      <div><div class="m-ts-name">${esc(sheet.PersonName || sheet.EmployeeName)}</div>
        <div class="m-ts-sub">${isCR ? 'Check request' : 'Timesheet'} · ${esc(methodLabel(sheet.PayMethod))}</div></div>
      ${statusBadge(sheet)}
    </div>
    ${notices.join('')}
    <div class="m-ts-lines">${lineCards || '<div class="m-empty"><p>No entries.</p></div>'}</div>
    <div class="m-ts-total"><span>Total · ${hours(totalHours) || 0} h</span><strong>${money(totalAmount)}</strong></div>
    ${canEdit ? '<button type="button" class="m-btn m-btn-secondary m-btn-full m-ts-gap" data-x="add">+ Add entry</button>' : ''}
    ${sumRows ? `<div class="m-section-header"><span class="m-section-title">By event code</span></div><div class="m-ts-card">${sumRows}</div>` : ''}
    <div class="m-section-header"><span class="m-section-title">Signatures</span></div>
    <div class="m-ts-sigs">
      ${isCR ? '' : sigBox('Employee', sheet.employeeSignatureValid ? sheet.EmployeeSignature : null, sheet.EmployeeSignedAt, sheet.EmployeeHash ? sheet.employeeSignatureValid : null)}
      ${sigBox('Supervisor', sheet.supervisorSignatureValid ? sheet.SupervisorSignature : null, sheet.ApprovedAt, sheet.ApprovedAt ? sheet.supervisorSignatureValid : null)}
    </div>
    ${actions.length ? `<div class="m-ts-actions">${actions.join('')}</div>` : ''}
    ${S.fromAll ? '' : historyHtml()}`);
}

function lineCard(l, { admin, canEdit }) {
  const diff = l.diff || {};
  const state = diff.state;   // added | deleted | changed | null
  const deleted = state === 'deleted';
  const time = l.StartTime || l.EndTime ? `${clock(l.StartTime)} – ${clock(l.EndTime)}` : '';
  const meta = [time, l.Hours !== null && l.Hours !== '' ? `${hours(l.Hours)} h` : '', codeLabel(l.Code)].filter(Boolean).join(' · ');
  // Admin: was vorher aus dem Dienstplan kam
  const fmt = { EventDate: (v) => day(v), StartTime: clock, EndTime: clock, Code: codeLabel, Amount: money, Hours: (v) => `${hours(v)} h` };
  const was = admin && state === 'changed'
    ? Object.entries(diff.fields || {}).map(([f, v]) => `${(fmt[f] || ((x) => x))(v) || '—'}`).join(' · ')
    : '';
  const tag = admin && state ? `<span class="m-ts-chip is-${state}">${state === 'deleted' ? 'removed' : state}</span>` : '';
  return `<div class="m-ts-line${state ? ` is-${state}` : ''}${canEdit ? ' is-tap' : ''}" ${canEdit ? `data-line="${l.id}"` : ''}>
      <div class="m-ts-line-top"><span class="m-ts-line-date">${esc(day(l.EventDate))}</span>${tag}
        <span class="m-ts-amt">${l.Amount === null ? '<span class="m-ts-warn">—</span>' : money(l.Amount)}</span></div>
      <div class="m-ts-line-name">${esc(l.EventName)}${Number(l.Sick) === 1 || l.Code === 'Sick' ? ' <span class="m-ts-chip is-sick">Sick</span>' : ''}</div>
      ${meta ? `<div class="m-ts-line-meta">${esc(meta)}</div>` : ''}
      ${was ? `<div class="m-ts-was">was ${esc(was)}</div>` : ''}
      ${l.Note ? `<div class="m-ts-line-note">${esc(l.Note)}</div>` : ''}
      ${canEdit ? `<span class="m-ts-line-go" aria-hidden="true">${deleted ? '↺' : '›'}</span>` : ''}
    </div>`;
}

// ─── Eintrag bearbeiten (Bottom Sheet) ───────────────────────
function editLine(lineId) {
  const { sheet, lines } = S.full;
  const admin = S.boot.isAdmin;
  const isCR = sheet.Kind === 'check_request';
  const l = lineId ? lines.find(x => String(x.id) === String(lineId)) : null;
  if (lineId && !l) return;
  if (l && l.diff?.state === 'deleted') {
    if (confirm('Restore this entry?')) lineAction('line_restore', l.id);
    return;
  }
  const ownCode = codes().find(c => Number(c.Active) && c.BenutzerID)?.Code
    || codes().find(c => Number(c.Active) && S.full?.rates?.[c.Code]?.own)?.Code || 'Default';
  const v = l || { EventDate: S.nav.today >= sheet.StartDate && S.nav.today <= sheet.EndDate ? S.nav.today : sheet.StartDate, EventName: '', Code: ownCode, StartTime: '', EndTime: '', Note: '' };
  const r0 = l ? { rate: l.Rate, type: l.RateType } : codeRate(v.Code);
  // Nur die Raten der Person (eigener Satz, Employee Database) + Code der Zeile; ohne eigene Sätze alle aktiven (05.11.2026, wie Web)
  const rates = S.full?.rates || {};
  const hasOwn = Object.values(rates).some(r => r?.own);
  const opts = codes().filter(c => c.Code === v.Code || (Number(c.Active) && (!hasOwn || rates[c.Code]?.own)))
    .map(c => `<option value="${esc(c.Code)}" ${c.Code === v.Code ? 'selected' : ''}>${esc(c.Label)}</option>`).join('');
  const { el, close } = dialog(`
    <div class="m-ts-dlg-title">${l ? 'Edit entry' : 'New entry'}</div>
    <label class="m-ts-field"><span>Date</span><input type="date" data-f="EventDate" value="${esc(v.EventDate)}" min="${esc(sheet.StartDate)}" max="${esc(sheet.EndDate)}"></label>
    <label class="m-ts-field"><span>Event</span><input type="text" data-f="EventName" value="${esc(v.EventName)}" placeholder="e.g. 10:15 AM Mass"></label>
    <label class="m-ts-field"><span>Code</span><select data-f="Code">${opts}</select></label>
    <label class="m-ts-check"><input type="checkbox" data-f="Sick" ${Number(v.Sick) ? 'checked' : ''}> <span>Sick leave <small>(paid at the normal rate of this code)</small></span></label>
    <div class="m-ts-row2">
      <label class="m-ts-field"><span>Start</span><input type="time" data-f="StartTime" value="${esc(String(v.StartTime || '').slice(0, 5))}"></label>
      <label class="m-ts-field"><span>End</span><input type="time" data-f="EndTime" value="${esc(String(v.EndTime || '').slice(0, 5))}"></label>
    </div>
    <div class="m-ts-calc"><span>Hours <strong data-calc="hours">${esc(hours(v.Hours)) || '—'}</strong></span><span>Amount <strong data-calc="amount">${esc(amountText(r0.rate, r0.type, v.Hours))}</strong></span></div>
    ${isCR && admin ? `<div class="m-ts-row2">
      <label class="m-ts-field"><span>Acct #</span><input type="text" data-f="Acct" value="${esc(v.Acct || '')}"></label>
      <label class="m-ts-field"><span>Class code</span><input type="text" data-f="ClassCode" value="${esc(v.ClassCode || '')}"></label></div>` : ''}
    <label class="m-ts-field"><span>Note</span><input type="text" data-f="Note" value="${esc(v.Note || '')}" placeholder="optional"></label>
    <div class="m-ts-dlg-actions">
      <button type="button" class="m-btn m-btn-secondary" data-d="cancel">Cancel</button>
      <button type="button" class="m-btn m-btn-primary" data-d="save">Save</button>
    </div>
    ${l ? `<div class="m-ts-dlg-more">
      ${admin && l.diff?.state === 'changed' ? '<button type="button" class="m-ts-link" data-d="revert">Reset to the schedule</button>' : ''}
      <button type="button" class="m-ts-link is-danger" data-d="delete">Remove entry</button></div>` : ''}`);

  const st = { rate: r0.rate, type: r0.type, hours: v.Hours };
  const recalc = () => {
    const s = el.querySelector('[data-f="StartTime"]').value, e = el.querySelector('[data-f="EndTime"]').value;
    if (/^\d{2}:\d{2}$/.test(s) && /^\d{2}:\d{2}$/.test(e)) {
      let d = (+e.slice(0, 2) * 60 + +e.slice(3)) - (+s.slice(0, 2) * 60 + +s.slice(3));
      if (d <= 0) d += 1440;
      st.hours = Math.round(d / 60 * 100) / 100;
    } else st.hours = null;
    el.querySelector('[data-calc="hours"]').textContent = hours(st.hours) || '—';
    el.querySelector('[data-calc="amount"]').textContent = amountText(st.rate, st.type, st.hours);
  };
  el.addEventListener('input', (e) => {
    if (e.target.dataset.f === 'Code') {
      // gleicher Code wie vorher: Satz der Zeile, sonst Satz der Person für den neuen Code
      const r = l && e.target.value === l.Code ? { rate: l.Rate, type: l.RateType } : codeRate(e.target.value);
      st.rate = r.rate; st.type = r.type;
    }
    recalc();
  });
  el.addEventListener('click', async (e) => {
    const d = e.target.closest('[data-d]')?.dataset.d;
    if (d === 'cancel') close();
    if (d === 'delete') { close(); lineAction('line_delete', l.id); }
    if (d === 'revert') { if (confirm('Reset this entry to the values from the schedule?')) { close(); lineAction('line_revert', l.id); } }
    if (d === 'save') {
      const fields = {};
      el.querySelectorAll('[data-f]').forEach(inp => { fields[inp.dataset.f] = inp.type === 'checkbox' ? (inp.checked ? '1' : '0') : inp.value; });
      const btn = e.target.closest('button');
      btn.disabled = true;
      try {
        S.full = { ...(await post('line_save', { sheetId: S.sheetId, lineId: l ? +l.id : 0, fields })), codes: S.full.codes };
        close();
        await drawSheet();
        showToast('Saved', 'ok');
      } catch (err) { btn.disabled = false; showToast(err.message, 'error'); }
    }
  });
}

async function lineAction(action, lineId) {
  try {
    S.full = { ...(await post(action, { sheetId: S.sheetId, lineId: +lineId })), codes: S.full.codes };
    await drawSheet();
  } catch (e) { showToast(e.message, 'error'); }
}

async function sheetAction(act) {
  const sheet = S.full.sheet;
  try {
    if (act === 'submit') {
      const sig = await signatureDialog({ title: 'Sign & submit', intro: 'By signing you confirm that this timesheet is correct. After submitting you cannot change it unless you withdraw it.', confirmText: 'Sign & submit' });
      if (!sig) return;
      S.full = { ...(await post('submit', { sheetId: sheet.id, signature: sig })), codes: S.full.codes };
      showToast('Signed and submitted', 'ok');
    } else if (act === 'withdraw') {
      if (!confirm('Withdraw your timesheet? Your signature is removed and you need to sign again afterwards.')) return;
      S.full = { ...(await post('withdraw', { sheetId: sheet.id })), codes: S.full.codes };
    } else if (act === 'approve' || act === 'approve-unsigned') {
      const unsigned = act === 'approve-unsigned';
      if (unsigned && !confirm(`${sheet.PersonName || 'The employee'} has not signed this timesheet. Approve it with your signature only?`)) return;
      const sig = await signatureDialog({ title: 'Approve & sign', intro: 'Your signature goes on this form as supervisor approval.', confirmText: 'Approve & sign' });
      if (!sig) return;
      const res = await post('approve', { sheetIds: [sheet.id], signature: sig, unsigned });
      const why = res.skipped?.[sheet.id];
      if (why) { showToast(`Not approved: ${why}`, 'warn'); return; }
      showToast('Approved', 'ok');
      S.full = null;
    } else if (act === 'return') {
      const note = await noteDialog();
      if (!note) return;
      S.full = { ...(await post('return', { sheetId: sheet.id, note })), codes: S.full.codes };
      showToast('Returned to the employee', 'ok');
    } else if (act === 'unapprove') {
      if (!confirm('Undo the approval? Your signature is removed from this form.')) return;
      S.full = { ...(await post('unapprove', { sheetId: sheet.id })), codes: S.full.codes };
    } else return;
    await drawSheet();
  } catch (e) { showToast(e.message, 'error'); }
}

// ─── Dialoge ─────────────────────────────────────────────────
function dialog(html, { onClose } = {}) {
  const ov = document.createElement('div');
  ov.className = 'm-ts-overlay';
  ov.innerHTML = `<div class="m-ts-dlg" role="dialog" aria-modal="true">${html}</div>`;
  document.body.appendChild(ov);
  let closed = false;
  const close = () => { if (closed) return; closed = true; ov.remove(); onClose?.(); };
  ov.addEventListener('click', (e) => { if (e.target === ov) close(); });
  return { el: ov.querySelector('.m-ts-dlg'), close };
}

function noteDialog() {
  return new Promise((resolve) => {
    let result = null;
    const { el, close } = dialog(`
      <div class="m-ts-dlg-title">Return to employee</div>
      <p class="m-ts-dlg-sub">The employee sees your note, corrects the timesheet and signs it again.</p>
      <label class="m-ts-field"><span>What needs to be fixed?</span><textarea rows="4"></textarea></label>
      <div class="m-ts-dlg-actions">
        <button type="button" class="m-btn m-btn-secondary" data-d="cancel">Cancel</button>
        <button type="button" class="m-btn m-btn-primary" data-d="ok">Return</button>
      </div>`, { onClose: () => resolve(result) });
    const ta = el.querySelector('textarea');
    setTimeout(() => ta.focus(), 60);
    el.addEventListener('click', (e) => {
      const d = e.target.closest('[data-d]')?.dataset.d;
      if (d === 'cancel') close();
      if (d === 'ok') {
        if (ta.value.trim().length < 3) { showToast('Please write a short note', 'warn'); return; }
        result = ta.value.trim(); close();
      }
    });
  });
}

/** Unterschrift: hinterlegte verwenden oder mit dem Finger zeichnen. */
async function signatureDialog({ title, intro, confirmText }) {
  let stored = null;
  try { stored = (await api('signature')).signature; } catch { /* ohne hinterlegte */ }
  return new Promise((resolve) => {
    let result = null;
    let pad = null;
    const { el, close } = dialog(`
      <div class="m-ts-dlg-title">${esc(title)}</div>
      ${intro ? `<p class="m-ts-dlg-sub">${esc(intro)}</p>` : ''}
      ${stored ? `<div class="m-ts-seg m-ts-seg-sm">
        <button type="button" data-mode="stored" class="is-on">Saved signature</button>
        <button type="button" data-mode="drawn">Draw a new one</button></div>` : ''}
      <div class="m-ts-sign-stored" ${stored ? '' : 'hidden'}>${stored ? `<img src="${esc(stored.Image)}" alt="Saved signature">` : ''}</div>
      <div class="m-ts-sign-draw" ${stored ? 'hidden' : ''}>
        <canvas class="m-ts-canvas" aria-label="Sign here"></canvas>
        <div class="m-ts-sign-stored m-ts-upload-preview" hidden><img alt="Uploaded signature"></div>
        <div class="m-ts-sign-row"><span>Sign with your finger.</span><button type="button" class="m-ts-link" data-d="clear">Clear</button></div>
        <label class="m-ts-link" style="display:inline-block;margin:4px 0 8px;">📷 Or upload a picture of your signature<input type="file" accept="image/*" hidden data-upload></label>
        <label class="m-ts-check"><input type="checkbox" data-remember ${stored ? '' : 'checked'}> Save as my signature for next time</label>
      </div>
      <div class="m-ts-dlg-actions">
        <button type="button" class="m-btn m-btn-secondary" data-d="cancel">Cancel</button>
        <button type="button" class="m-btn m-btn-primary" data-d="ok">${esc(confirmText || 'Sign')}</button>
      </div>`, { onClose: () => { pad?.destroy(); resolve(result); } });
    let mode = stored ? 'stored' : 'drawn';
    pad = new SignaturePad(el.querySelector('.m-ts-canvas'));
    // Hochgeladenes Bild ersetzt das Zeichenfeld (05.11.2026)
    const upload = attachSignatureUpload({ input: el.querySelector('[data-upload]'), canvas: el.querySelector('.m-ts-canvas'),
      preview: el.querySelector('.m-ts-upload-preview'), onError: (msg) => showToast(msg, 'warn'), onReset: () => requestAnimationFrame(() => pad._resize()) });
    const setMode = (m) => {
      mode = m;
      el.querySelectorAll('[data-mode]').forEach(b => b.classList.toggle('is-on', b.dataset.mode === m));
      el.querySelector('.m-ts-sign-stored').hidden = m !== 'stored';
      el.querySelector('.m-ts-sign-draw').hidden = m !== 'drawn';
      if (m === 'drawn') requestAnimationFrame(() => pad._resize());
    };
    el.addEventListener('click', (e) => {
      const m = e.target.closest('[data-mode]')?.dataset.mode;
      if (m) { setMode(m); return; }
      const d = e.target.closest('[data-d]')?.dataset.d;
      if (d === 'clear') { pad.clear(); upload.reset(); }
      if (d === 'cancel') close();
      if (d === 'ok') {
        if (mode === 'stored') { result = { mode: 'stored' }; close(); return; }
        const image = upload.image || pad.toDataURL();
        if (!image) { showToast('Please sign in the box first', 'warn'); return; }
        result = { mode: 'drawn', image, remember: !!el.querySelector('[data-remember]')?.checked };
        close();
      }
    });
    requestAnimationFrame(() => pad._resize());
  });
}

// ─── Events ──────────────────────────────────────────────────
async function onClick(e) {
  const x = e.target.closest('[data-x]');
  if (x) {
    const a = x.dataset.x;
    if (a === 'prev') return S.nav && loadPeriod(S.nav.prevDate);
    if (a === 'next') return S.nav && loadPeriod(S.nav.nextDate);
    if (a === 'view') {
      S.view = x.dataset.view; S.sheetId = null; S.full = null;
      try { localStorage.setItem(VIEW_KEY, S.view); } catch { /* privat */ }
      return draw();
    }
    if (a === 'back') { S.sheetId = null; S.full = null; return draw(); }
    if (a === 'approve-all') return approveAll();
    if (a === 'add') return editLine(null);
    if (a === 'start-mine') {
      try {
        S.full = await post('sheet_create', { periodId: S.nav.period.id, userId: S.boot.userId });
        S.sheetId = S.full.sheet.id;
        await drawSheet();
        editLine(null);
      } catch (err) { showToast(err.message, 'error'); }
      return;
    }
    return sheetAction(a);
  }
  const open = e.target.closest('[data-open]');
  if (open) { S.sheetId = open.dataset.open; S.full = null; S.fromAll = S.view === 'all'; return draw(); }
  const goto = e.target.closest('[data-goto]');
  if (goto) { if (S.boot.isAdmin) S.view = 'mine'; return loadPeriod(goto.dataset.goto); }
  const line = e.target.closest('[data-line]');
  if (line) editLine(line.dataset.line);
}
