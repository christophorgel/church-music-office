/**
 * /mobile/modules/dashboard.js — Choir-member home screen
 *
 * Shows: greeting, KPIs (upcoming choir & cantor duties), and quick-link
 * buttons that navigate to the other modules.
 */

import {
  cachedTable, esc, formatDateParts, formatTime,
  isWithChoir, isCantorService, myUpcomingServices, rolesText
} from './_shared.js';
import { navigate, openSheet } from '/mobile/app.js';
import { parishNow, parishToday } from '/src/core/parish-time.js';

export async function render(container, ctx) {
  const profile = ctx.profile || {};
  const myId = String(profile.BenutzerID || profile.id || '');
  const firstName = profile.Vorname || ctx.user?.vorname || '';

  const [dienste, absences] = await Promise.all([
    cachedTable('Dienste'),
    cachedTable('Absences'),
  ]);

  const today = parishToday();
  // Seit 05.11.2026 ohne Verfügbarkeits-Fenster (das gilt nur für Abwesenheitsmeldungen)
  const upcoming = (dienste || []).filter(d => d.Datum && String(d.Datum).slice(0, 10) >= today);
  const mine = await myUpcomingServices(myId, profile.StaffChoirs);

  // Cantor assignments: only if I am Kantor and assigned
  const isKantor = profile.Kantor === true || profile.Kantor === 'true' || profile.Kantor === 1;
  const cantorDuties = isKantor
    ? upcoming
        .filter(d => isCantorService(d))
        .filter(d => String(d.KantorID || d.BenutzerID || '') === myId)
        .sort(byDateTime)
    : [];

  const greetName = firstName ? `, ${esc(firstName)}` : '';
  const greet = greetingForHour(parishNow().hour);   // the parish's hour, not the phone's

  let html = `
    <div class="m-greet">
      <div class="m-greet-hello">${greet}${greetName}</div>
      <div class="m-greet-sub">Here's what's coming up.</div>
    </div>

    <div class="m-kpi-row">
      <div class="m-kpi">
        <div class="m-kpi-label">My services</div>
        <div class="m-kpi-value">${mine.length}</div>
      </div>
      ${isKantor ? `
        <div class="m-kpi">
          <div class="m-kpi-label">Cantor</div>
          <div class="m-kpi-value">${cantorDuties.length}</div>
        </div>
      ` : `
        <div class="m-kpi">
          <div class="m-kpi-label">Upcoming services</div>
          <div class="m-kpi-value">${upcoming.length}</div>
        </div>
      `}
    </div>

    <button class="m-btn m-btn-primary m-btn-full" data-sheet="absences" style="margin-bottom:14px;">
      ✋ Request an absence
    </button>
  `;

  // Meine nächsten 5 Dienste (Kantor, Organist, Koordination, Chor) — wie der Reiter Services
  if (mine.length > 0) {
    html += `
      <div class="m-section-header">
        <span class="m-section-title">My next services</span>
        <button class="m-btn m-btn-secondary m-btn-sm" data-go="services">View all</button>
      </div>
    `;
    mine.slice(0, 5).forEach(m => {
      html += renderDutyRow(m.d, m.roles);
    });
  } else {
    html += `
      <div class="m-empty">
        <div class="m-empty-icon">🎵</div>
        <p>No upcoming services for you.</p>
      </div>
    `;
  }

  container.innerHTML = html;

  // Quick-links → Bottom-Tab-Navigation
  container.querySelectorAll('[data-go]').forEach(btn => {
    btn.addEventListener('click', () => navigate(btn.dataset.go));
  });
  // Absence-Sheet aus dem Dashboard
  container.querySelectorAll('[data-sheet]').forEach(btn => {
    btn.addEventListener('click', () => openSheet(btn.dataset.sheet, '✋ Absences'));
  });
}

function byDateTime(a, b) {
  const dc = (a.Datum || '').localeCompare(b.Datum || '');
  if (dc !== 0) return dc;
  return (a.Uhrzeit || '').localeCompare(b.Uhrzeit || '');
}

function renderDutyRow(d, roles = []) {
  const dp = formatDateParts(d.Datum);
  const time = formatTime(d.Uhrzeit);
  const feast = d.Feast || 'Service';
  return `
    <div class="m-list-link">
      <div class="m-list-link-body">
        <div class="m-list-link-title">${esc(feast)}</div>
        <div class="m-list-link-sub">${esc(dp.day)}, ${esc(dp.month)} ${esc(dp.big)}${time ? ' · ' + esc(time) : ''}${roles.length ? ' · ' + esc(rolesText(roles)) : ''}</div>
      </div>
    </div>
  `;
}

function greetingForHour(h) {
  if (h < 12) return 'Good morning';
  if (h < 18) return 'Good afternoon';
  return 'Good evening';
}
