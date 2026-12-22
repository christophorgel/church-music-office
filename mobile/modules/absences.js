/**
 * /mobile/modules/absences.js — Choir absence requests
 *
 * Card states for the current member:
 *   Present (default)  → tap → reason prompt → POST → Pending
 *   Pending            → tap → DELETE → Present
 *   Absent (approved)  → admin-only — non-admin sees but cannot toggle
 *   Denied             → tap → reason prompt → PUT → Pending
 */

import {
  cachedTable, esc, formatDateParts, formatTime,
  weekKey, formatWeekRange, getDateWindow, inWindow,
  isWithChoir, typeLabel, ensureTypeNames
} from './_shared.js';
import { invalidateCache, showToast, promptReason } from '/mobile/app.js';

const DB = '/api/db-proxy.php';

export async function render(container, ctx) {
  await ensureTypeNames();
  const profile = ctx.profile;
  if (!profile) {
    container.innerHTML = errorBox('Could not load your profile.');
    return;
  }
  const myId = String(profile.BenutzerID || profile.id || '');
  if (!myId) {
    container.innerHTML = errorBox('Your account is missing a BenutzerID. Please contact the office.');
    return;
  }

  // Section-leader role unlocks Type 6 (SL Rehearsal) cards
  const isSL = profile.Sektionsleiter === true || profile.Sektionsleiter === 'true'
            || profile.SectionLeader === true || profile.SectionLeader === 'true'
            || profile.Sektionsleiter === 1 || profile.SectionLeader === 1;

  const myName = `${profile.Vorname || ''} ${profile.Nachname || ''}`.trim() || 'you';

  container.innerHTML = `
    <div class="m-toolbar-card">
      <div class="m-toolbar-label">Absences for</div>
      <div class="m-toolbar-name">${esc(myName)}</div>
    </div>
    <div id="m-abs-list"></div>
  `;

  await renderList(container, myId, isSL);
}

async function renderList(container, myId, isSL) {
  const list = container.querySelector('#m-abs-list');
  list.innerHTML = '<div class="m-center"><div class="m-spinner-sm"></div></div>';

  const [dienste, absences] = await Promise.all([
    cachedTable('Dienste'),
    cachedTable('Absences')
  ]);

  const win = getDateWindow();

  const upcoming = (dienste || [])
    .filter(d => {
      if (!d.Datum || !inWindow(d.Datum, win)) return false;
      const a = Number(d.Auswahl);
      if (a === 5) return true;            // Choir Rehearsal
      if (a === 6) return isSL;            // SL Rehearsal — SL only
      return isWithChoir(d);               // Services where the choir sings
    })
    .sort(byDateTime);

  if (!upcoming.length) {
    list.innerHTML = `
      <div class="m-empty">
        <div class="m-empty-icon">🎵</div>
        <p>No choir events in this date range.</p>
      </div>
    `;
    return;
  }

  // Group by week
  const weeks = new Map();
  upcoming.forEach(d => {
    const wk = weekKey(d.Datum);
    if (!weeks.has(wk)) weeks.set(wk, { iso: d.Datum, items: [] });
    weeks.get(wk).items.push(d);
  });

  let html = '';
  Array.from(weeks.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .forEach(([, week]) => {
      html += `
        <div class="m-week-section">
          <div class="m-week-header">Week of ${esc(formatWeekRange(week.iso))}</div>
      `;
      week.items.forEach(d => {
        html += renderCard(d, myId, absences);
      });
      html += `</div>`;
    });

  list.innerHTML = html;

  list.addEventListener('click', e => {
    const card = e.target.closest('.m-event-card[data-event-id]');
    if (!card || card.classList.contains('is-busy')) return;
    if (card.dataset.status === 'approved') {
      showToast('Only an admin can change an approved absence', 'warn');
      return;
    }
    toggleAbsence(card, myId);
  });
}

function renderCard(d, myId, absences) {
  const dp = formatDateParts(d.Datum);
  const time = formatTime(d.Uhrzeit);
  const feast = d.Feast || 'Service';
  const dId = String(d.DiensteID);
  const type = typeLabel(d.Auswahl);

  const rec = (absences || []).find(a =>
    String(a.DiensteID) === dId && String(a.BenutzerID) === myId
  );
  const status = rec ? (rec.Status || 'approved').toLowerCase() : '';

  let cls = 'm-event-card is-present';
  let icon = '✓';
  let label = 'Present';
  if (status === 'approved')      { cls = 'm-event-card is-absent';  icon = '✕'; label = 'Absent'; }
  else if (status === 'pending')  { cls = 'm-event-card is-pending'; icon = '⏳'; label = 'Pending'; }
  else if (status === 'denied')   { cls = 'm-event-card is-denied';  icon = '⊘'; label = 'Denied'; }

  const recordId = rec?.AbsencesID || rec?.id || '';

  return `
    <div class="${cls}"
         data-event-id="${esc(dId)}"
         data-record-id="${esc(recordId)}"
         data-status="${esc(status)}">
      <div class="m-event-type">${esc(type)}</div>
      <div class="m-event-date">
        <div class="m-event-day">${esc(dp.day)}</div>
        <div class="m-event-bigday">${esc(dp.big)}</div>
        <div class="m-event-month">${esc(dp.month)}</div>
        ${time ? `<div class="m-event-time">${esc(time)}</div>` : ''}
      </div>
      <div class="m-event-body">
        <div class="m-event-title">${esc(feast)}</div>
        <div class="m-event-meta">${esc(label)}</div>
      </div>
      <div class="m-event-status">
        <div class="m-status-icon">${icon}</div>
      </div>
    </div>
  `;
}

async function toggleAbsence(card, myId) {
  const eventId  = card.dataset.eventId;
  const recordId = card.dataset.recordId;
  const status   = card.dataset.status;

  // For new requests OR re-request after denial → ask for reason first
  let reason = '';
  if (!status || status === 'denied') {
    reason = await promptReason();
    if (!reason) return;
  }

  card.classList.add('is-busy');

  try {
    if (status === 'pending' && recordId) {
      // CANCEL pending request
      const res = await fetch(`${DB}?table=Absences&id=${encodeURIComponent(recordId)}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' }
      });
      if (!res.ok) throw new Error(`Cancel failed (${res.status})`);
      setCardState(card, '');
      invalidateCache('Absences');
      showToast('Request cancelled', 'ok');

    } else if (status === 'denied' && recordId) {
      // RE-REQUEST denied absence (PUT to pending with new reason)
      const res = await fetch(`${DB}?table=Absences&id=${encodeURIComponent(recordId)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fields: { Status: 'pending', Grund: reason } })
      });
      if (!res.ok) throw new Error(`Re-request failed (${res.status})`);
      setCardState(card, 'pending', recordId);
      invalidateCache('Absences');
      showToast('Re-requested', 'ok');

    } else {
      // CREATE new pending absence
      const res = await fetch(`${DB}?table=Absences`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fields: {
            DiensteID:  parseInt(eventId, 10),
            BenutzerID: parseInt(myId, 10),
            Status:     'pending',
            Grund:      reason
          }
        })
      });
      if (!res.ok) throw new Error(`Request failed (${res.status})`);
      const json = await res.json().catch(() => ({}));
      const newId = json.id || json.data?.id || json.AbsencesID;
      if (!newId) throw new Error('Server returned no record ID');
      setCardState(card, 'pending', String(newId));
      invalidateCache('Absences');
      showToast('Absence requested', 'ok');
    }
  } catch (e) {
    showToast(e.message || 'Error saving', 'error');
  } finally {
    card.classList.remove('is-busy');
  }
}

function setCardState(card, status, newRecordId = '') {
  card.classList.remove('is-present', 'is-pending', 'is-absent', 'is-denied');
  card.dataset.status = status;
  card.dataset.recordId = newRecordId;
  const iconEl  = card.querySelector('.m-status-icon');
  const labelEl = card.querySelector('.m-event-meta');
  if (status === 'pending')       { card.classList.add('is-pending'); iconEl.textContent = '⏳'; labelEl.textContent = 'Pending'; }
  else if (status === 'approved') { card.classList.add('is-absent');  iconEl.textContent = '✕'; labelEl.textContent = 'Absent'; }
  else if (status === 'denied')   { card.classList.add('is-denied');  iconEl.textContent = '⊘'; labelEl.textContent = 'Denied'; }
  else                            { card.classList.add('is-present'); iconEl.textContent = '✓'; labelEl.textContent = 'Present'; }
}

function byDateTime(a, b) {
  const dc = (a.Datum || '').localeCompare(b.Datum || '');
  if (dc !== 0) return dc;
  return (a.Uhrzeit || '').localeCompare(b.Uhrzeit || '');
}

function errorBox(msg) {
  return `<div class="m-error">${esc(msg)}</div>`;
}
