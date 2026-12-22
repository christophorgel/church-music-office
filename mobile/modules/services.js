/**
 * /mobile/modules/services.js — Read-only list of MY upcoming services
 *
 * Zeigt nur Dienste, bei denen der eingeloggte User
 *   (a) als Kantor eingetragen ist (Dienste.BenutzerID == myId)  ODER
 *   (b) einer seiner Chöre singt (ServiceChoirs ∩ ChoirMembers des Users).
 * Seit 05.11.2026 über myUpcomingServices (_shared.js): auch Organist und Event coordination, ohne Verfügbarkeits-Fenster.
 */

import {
  cachedTable, esc, formatDateParts, formatTime,
  weekKey, formatWeekRange, typeLabel, myUpcomingServices, rolesText, ensureTypeNames
} from './_shared.js';
import { parishToday } from '/src/core/parish-time.js';

export async function render(container, ctx) {
  const profile = ctx.profile || {};
  const myId = String(profile.BenutzerID || profile.id || '');
  const [mine] = await Promise.all([myUpcomingServices(myId, profile.StaffChoirs), ensureTypeNames()]);

  if (!mine.length) {
    container.innerHTML = `
      <div class="m-empty">
        <div class="m-empty-icon">⛪</div>
        <p>No upcoming services for you (as cantor, organist or with your choir).</p>
      </div>`;
    return;
  }

  // Nach Woche gruppieren
  const weeks = new Map();
  mine.forEach(m => {
    const wk = weekKey(m.d.Datum);
    if (!weeks.has(wk)) weeks.set(wk, { iso: m.d.Datum, items: [] });
    weeks.get(wk).items.push(m);
  });

  let html = '';
  Array.from(weeks.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .forEach(([, week]) => {
      html += `<div class="m-week-section">
        <div class="m-week-header">Week of ${esc(formatWeekRange(week.iso))}</div>`;
      week.items.forEach(m => { html += renderCard(m.d, m.roles); });
      html += `</div>`;
    });

  container.innerHTML = html;
}

function isActive(v) {
  return v === undefined || v === null || v === '' || v === true || v === 'true' || v === 1 || v === '1';
}

function renderCard(d, roles) {
  const dp = formatDateParts(d.Datum);
  const time = formatTime(d.Uhrzeit);
  const feast = d.Feast || 'Service';
  const type = typeLabel(d.Auswahl);
  const isCantor = roles.some(r => r !== 'Choir');   // eigene Aufgabe hervorheben
  const meta = rolesText(roles);

  return `
    <div class="m-event-card ${isCantor ? 'is-mine' : ''}" style="cursor:default;">
      <div class="m-event-type">${esc(type)}</div>
      <div class="m-event-date">
        <div class="m-event-day">${esc(dp.day)}</div>
        <div class="m-event-bigday">${esc(dp.big)}</div>
        <div class="m-event-month">${esc(dp.month)}</div>
        ${time ? `<div class="m-event-time">${esc(time)}</div>` : ''}
      </div>
      <div class="m-event-body">
        <div class="m-event-title">${esc(feast)}</div>
        <div class="m-event-meta">${esc(meta)}</div>
      </div>
    </div>
  `;
}

function byDateTime(a, b) {
  const dc = (a.Datum || '').localeCompare(b.Datum || '');
  if (dc !== 0) return dc;
  return (a.Uhrzeit || '').localeCompare(b.Uhrzeit || '');
}
