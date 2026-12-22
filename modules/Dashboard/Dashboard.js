/**
 * /modules/Dashboard/Dashboard.js
 * 
 * UPDATED: 
 * - Sortierung nach Datum + Uhrzeit (früheste zuerst)
 * - View All öffnet Modal mit kompletter Liste
 * - Filtert nach Settings.AvailabilityEndDate
 * - FIX: Benutzer-Suche über Email, BenutzerID als Record-ID
 */

import { authService } from '/src/core/auth-service.js';
import { dataService } from '/src/core/data-service.js';
import { configService } from '/src/core/config-service.js';
import { notify } from '/src/core/notifications.js';
import { logger } from '/src/core/logger.js';
import { escapeHtml, formatUsPhone, ymdToString } from '/src/core/utils.js';
import { attachUsDateInput, attachBirthdayInput } from '/src/core/us-datetime.js';
import { modalManager } from '/src/components/modal-manager.js';
import { parseDay, parishToday, formatDay, formatClock, isDay } from '/src/core/parish-time.js';
import { isChoirMember, isSectionLeader, isKantor, isOrganist } from '/src/core/user-roles.js';
import { buildServiceChoirMap } from '/src/core/service-choirs.js';
import { checkNewPassword } from '/src/core/password-check.js';

let birthdayCtrl = null;

// Globale Variablen für View All
let allChoirDuties = [];
let allCantorDuties = [];
let availabilityEndDate = null; // Aus AppConfig

// escapeHtml imported from utils.js

function getFields(rec) {
  return rec?.fields ?? rec ?? {};
}

function pick(obj, keys, fallback = '') {
  for (const k of keys) {
    if (obj && obj[k] !== undefined && obj[k] !== null && obj[k] !== '') return obj[k];
  }
  return fallback;
}

function setText(id, value) {
  const el = document.getElementById(id);
  if (el) el.textContent = value;
}

function setBadge(id, value) {
  const el = document.getElementById(id);
  if (el) el.textContent = String(value);
}

// Karte + zugehörigen KPI-Block ein-/ausblenden (z.B. Choir/Cantor Duties für User ohne Musikrolle)
function toggleCard(cardId, kpiId, show) {
  const card = document.getElementById(cardId);
  if (card) card.hidden = !show;
  const kpi = document.getElementById(kpiId);
  if (kpi) kpi.hidden = !show;
}

function initials(first, last, fallback = '?') {
  const a = (first || '').trim().charAt(0).toUpperCase();
  const b = (last || '').trim().charAt(0).toUpperCase();
  const out = `${a}${b}`.trim();
  return out || fallback;
}

// Avatar-Kontext: hält Namen + BenutzerID, damit Profilbild/Initialen jederzeit neu gerendert werden können.
const _avatarCtx = { id: null, first: '', last: '', label: '' };

function avatarInitials() {
  return initials(_avatarCtx.first, _avatarCtx.last, (_avatarCtx.label || '?').charAt(0).toUpperCase());
}

/** Setzt den Header-Avatar: Bild wenn vorhanden, sonst Initialen. */
function renderAvatar(profilePhoto) {
  const el = document.getElementById('profileAvatar');
  if (!el) return;
  if (profilePhoto && _avatarCtx.id) {
    el.classList.add('has-photo');
    el.innerHTML = `<img class="avatar-img" alt="" src="/api/profile-photo.php?id=${encodeURIComponent(_avatarCtx.id)}&v=${encodeURIComponent(profilePhoto)}">`;
  } else {
    el.classList.remove('has-photo');
    el.textContent = avatarInitials();
  }
}

/** Vorschau im Profil-Dialog aktualisieren. */
function renderDialogPhotoPreview(profilePhoto) {
  const el = document.getElementById('profilePhotoPreview');
  if (!el) return;
  if (profilePhoto && _avatarCtx.id) {
    el.classList.add('has-photo');
    el.innerHTML = `<img class="avatar-img" alt="" src="/api/profile-photo.php?id=${encodeURIComponent(_avatarCtx.id)}&v=${encodeURIComponent(profilePhoto)}">`;
  } else {
    el.classList.remove('has-photo');
    el.textContent = avatarInitials();
  }
}

// Service days are 'YYYY-MM-DD' days of the parish: compared and written as strings
function formatShortDate(dateStr) {
  return formatDay(dateStr, { month: 'short', day: '2-digit' });
}

function formatFullDate(dateStr) {
  return formatDay(dateStr, 'weekday');
}

// formatClock imported from parish-time.js

/*
 * A birthday is a day ('YYYY-MM-DD'), read from the text alone: a stored day (with a time after
 * it, as older rows have), DD.MM.YYYY or the US M/D/YYYY. No Date, so no zone moves it.
 */
function toISODate(value) {
  if (value === null || value === undefined || value === '') return '';

  const str = String(value).trim();

  if (/^\d{4}-\d{2}-\d{2}[T ]/.test(str)) return str.slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return str;

  const m = str.match(/^(\d{2})\.(\d{2})\.(\d{4})$/);
  if (m) return `${m[3]}-${m[2]}-${m[1]}`;

  const us = str.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (us) {
    const day = ymdToString(Number(us[3]), Number(us[1]), Number(us[2]));
    return isDay(day) ? day : '';
  }

  return '';
}

function renderHeaderAndProfile(user) {
  const first = pick(user, ['vorname', 'Vorname'], '');
  const last = pick(user, ['nachname', 'Nachname'], '');
  const email = pick(user, ['email', 'Email'], '');

  const fullName = `${first} ${last}`.trim();
  const label = fullName || email || 'User';

  setText('headerName', `Hello, ${label}!`);
  setText('headerSubtitle', 'Overview of your upcoming duties');

  setText('profileFullName', label);
  setText('profileEmail', fullName ? email : '');

  _avatarCtx.first = first;
  _avatarCtx.last = last;
  _avatarCtx.label = label;
  renderAvatar(null); // zunächst Initialen; Profilbild folgt in applyProfileFormValues
}

function applyProfileFormValues(profileRow, sessionUser) {
  const birthdayRaw =
    pick(profileRow, ['Geburtstag', 'geburtstag'], '') ||
    pick(sessionUser, ['Geburtstag', 'geburtstag'], '');

  const addressRaw =
    pick(profileRow, ['Address', 'address', 'Adresse', 'adresse'], '') ||
    pick(sessionUser, ['Address', 'address', 'Adresse', 'adresse'], '');

  const phoneRaw =
    pick(profileRow, ['Phone', 'phone', 'Telefon', 'telefon'], '') ||
    pick(sessionUser, ['Phone', 'phone', 'Telefon', 'telefon'], '');

  const birthdayISO = toISODate(birthdayRaw);

  const birthdayInput = document.getElementById('birthdayInput');
  const addressInput = document.getElementById('addressInput');
  const phoneInput = document.getElementById('phoneInput');

  if (birthdayInput) {
    // Controller ans konkrete Element binden — bei Tab-Neuaufbau ist das Input neu,
    // ein modul-globaler Controller würde sonst am alten, entfernten Element hängen
    // (→ Feld bliebe leer). Pro Element nur einmal attachen.
    if (!birthdayInput._dateCtrl) birthdayInput._dateCtrl = attachBirthdayInput(birthdayInput);   // Jahr optional
    birthdayCtrl = birthdayInput._dateCtrl;
    birthdayCtrl.setValue(birthdayISO || '');
  }
  if (addressInput) addressInput.value = addressRaw || '';
  if (phoneInput) {
    phoneInput.value = formatUsPhone(phoneRaw || '');
    if (!phoneInput._usPhoneWired) {
      phoneInput._usPhoneWired = true;
      phoneInput.addEventListener('input', () => {
        const start = phoneInput.value.length;
        phoneInput.value = formatUsPhone(phoneInput.value);
        // Cursor ans Ende, wenn am Ende getippt wurde
        if (start >= phoneInput.value.length) phoneInput.setSelectionRange(phoneInput.value.length, phoneInput.value.length);
      });
    }
  }

  // Profilbild: BenutzerID + aktuelles Foto in den Avatar-Kontext übernehmen
  _avatarCtx.id = pick(profileRow, ['id', 'ID', 'BenutzerID', 'benutzerId'], _avatarCtx.id);
  const photo = pick(profileRow, ['ProfilePhoto', 'profilePhoto'], '') || null;
  renderAvatar(photo);
  renderDialogPhotoPreview(photo);
}

function renderList(containerId, items) {
  const container = document.getElementById(containerId);
  if (!container) return;

  if (!items.length) {
    container.innerHTML = `
      <div class="service-item">
        <div>
          <div class="service-title">No upcoming items</div>
          <div class="service-sub">You are all set.</div>
        </div>
        <span class="service-badge">✓</span>
      </div>
    `;
    return;
  }

  container.innerHTML = items.map((it) => {
    const date = formatShortDate(it.date);
    const time = formatClock(it.time);
    const right = `${date}${time ? ' • ' + time : ''}`.trim();
    const sub = `${it.location || ''}`.trim();
    // Proben farblich/visuell von Gesangs-Diensten abheben
    const rehearsalClass = it.isRehearsal ? ' service-item--rehearsal' : '';
    const tag = it.isRehearsal ? '<span class="service-tag">Rehearsal</span>' : '';

    return `
      <div class="service-item${rehearsalClass}" tabindex="0">
        <div>
          <div class="service-title">${escapeHtml(it.title)}${tag}</div>
          <div class="service-sub">${escapeHtml(sub)}</div>
        </div>
        <span class="service-badge">${escapeHtml(right || '—')}</span>
      </div>
    `;
  }).join('');
}

// Substitute-/Zusatzmusiker-Einträge (ServiceMusicians). Die Tabelle steht nicht in der Tabellenliste des
// dataService, daher direkt über den db-proxy (lesen dürfen alle angemeldeten Benutzer).
let serviceMusicianRows = [];
async function loadServiceMusicians() {
  try {
    const r = await fetch('/api/db-proxy.php?table=ServiceMusicians', { credentials: 'same-origin' });
    const d = await r.json();
    serviceMusicianRows = Array.isArray(d) ? d : (d.records || d.rows || []);
  } catch (e) {
    logger.warn('Dashboard: ServiceMusicians not loaded', e);
    serviceMusicianRows = [];
  }
}

function buildChoirDuties(servicesRaw, userId, limit = 5) {
  const today = parishToday();

  if (!userId) return [];

  // Aktive Chor-Mitgliedschaften des eingeloggten Nutzers → Set von ChoirIDs.
  const myChoirIds = new Set(
    (dataService.get('ChoirMembers') || [])
      .map(getFields)
      .filter((m) => {
        const active = pick(m, ['Active', 'active'], 1);
        const isActive = active === true || active === 1 || active === '1';
        return isActive && String(pick(m, ['BenutzerID', 'benutzerId'], '')) === String(userId);
      })
      .map((m) => String(pick(m, ['ChoirID', 'choirId'], '')))
  );

  // Termine, bei denen der Nutzer als Substitute/Zusatzmusiker eingetragen ist (Services → Additional musicians,
  // Sitzplan „+ Add substitute"; ServiceMusicians) — auch ohne eigene Chor-Mitgliedschaft (15.10.2026)
  const mySubRoles = new Map(
    serviceMusicianRows
      .map(getFields)
      .filter((m) => String(pick(m, ['BenutzerID', 'benutzerId'], '')) === String(userId))
      .map((m) => [String(pick(m, ['DiensteID', 'diensteId'], '')), String(pick(m, ['Role', 'role'], '') || '')])
  );

  if (myChoirIds.size === 0 && mySubRoles.size === 0) return [];

  // diensteId → [choirId, …] aus der ServiceChoirs-Junction.
  const serviceChoirMap = buildServiceChoirMap();

  const services = (servicesRaw || []).map(getFields);

  const filtered = services
    .filter((s) => {
      const d = parseDay(pick(s, ['Datum', 'datum'], null));
      if (!d || d < today) return false;

      // Prüfe AvailabilityEndDate aus Settings
      const endDay = parseDay(availabilityEndDate);
      if (endDay && d > endDay) return false;

      // Nur Dienste/Proben, denen ein Chor des Nutzers zugeordnet ist
      // (analog zu Kantoren-Diensten: nur wo der Nutzer eingetragen ist).
      const diensteId = String(pick(s, ['id', 'ID', 'DiensteID', 'diensteId'], ''));
      if (mySubRoles.has(diensteId)) return true;
      const assigned = serviceChoirMap[diensteId] || [];
      return assigned.some((cid) => myChoirIds.has(String(cid)));
    })
    .sort((a, b) => {
      // Sortiere nach Datum + Uhrzeit (früheste zuerst)
      const dateA = pick(a, ['Datum', 'datum'], '');
      const dateB = pick(b, ['Datum', 'datum'], '');
      const dateComp = dateA.localeCompare(dateB);
      if (dateComp !== 0) return dateComp;
      
      // Bei gleichem Datum: nach Uhrzeit sortieren
      const timeA = pick(a, ['Uhrzeit', 'uhrzeit', 'Time', 'time'], '00:00');
      const timeB = pick(b, ['Uhrzeit', 'uhrzeit', 'Time', 'time'], '00:00');
      return timeA.localeCompare(timeB);
    });

  const mapped = filtered.map((s) => {
    const typeCode = Number(pick(s, ['Auswahl', 'typ_code', 'ServiceTypesID', 'serviceTypesId'], 0));
    const feast = pick(s, ['Feast', 'feast'], '');
    let title = feast || 'Service';

    const isRehearsal = typeCode === 5 || typeCode === 6;
    if (typeCode === 5) title = 'Choir Rehearsal';
    if (typeCode === 6) title = 'Section Leader Rehearsal';
    if (typeCode === 9) title = 'Concert';
    const subId = String(pick(s, ['id', 'ID', 'DiensteID', 'diensteId'], ''));
    if (mySubRoles.has(subId)) title += ` · ${mySubRoles.get(subId) || 'Substitute'}`;

    return {
      date: pick(s, ['Datum', 'datum'], ''),
      title,
      time: pick(s, ['Uhrzeit', 'uhrzeit', 'Time', 'time'], ''),
      location: pick(s, ['Ort', 'ort', 'Location', 'location'], configService.get('church_name', 'St. Ignatius')),
      isRehearsal,
    };
  });

  return limit ? mapped.slice(0, limit) : mapped;
}

function buildCantorAssignments(servicesRaw, user, limit = 5) {
  const today = parishToday();

  const userId = pick(user, ['id', 'ID'], null);
  if (!userId) return [];

  const services = (servicesRaw || []).map(getFields);

  const filtered = services
    .filter((s) => {
      const d = parseDay(pick(s, ['Datum', 'datum'], null));
      if (!d || d < today) return false;
      
      // Prüfe AvailabilityEndDate aus Settings
      const endDay = parseDay(availabilityEndDate);
      if (endDay && d > endDay) return false;

      const cantorId = pick(s, ['KantorID', 'kantorId', 'BenutzerID', 'benutzerId'], null);
      return String(cantorId ?? '') === String(userId);
    })
    .sort((a, b) => {
      // Sortiere nach Datum + Uhrzeit (früheste zuerst)
      const dateA = pick(a, ['Datum', 'datum'], '');
      const dateB = pick(b, ['Datum', 'datum'], '');
      const dateComp = dateA.localeCompare(dateB);
      if (dateComp !== 0) return dateComp;
      
      // Bei gleichem Datum: nach Uhrzeit sortieren
      const timeA = pick(a, ['Uhrzeit', 'uhrzeit', 'Time', 'time'], '00:00');
      const timeB = pick(b, ['Uhrzeit', 'uhrzeit', 'Time', 'time'], '00:00');
      return timeA.localeCompare(timeB);
    });

  const mapped = filtered.map((s) => {
    const typeCode = Number(pick(s, ['Auswahl', 'typ_code', 'ServiceTypesID', 'serviceTypesId'], 0));
    const feast = pick(s, ['Feast', 'feast'], '');

    let title = feast;
    if (!title) {
      switch (typeCode) {
        case 1: title = 'Mass'; break;
        case 7: title = 'Funeral'; break;
        case 8: title = 'Wedding'; break;
        case 9: title = 'Concert'; break;
        default: title = 'Service';
      }
    }

    return {
      date: pick(s, ['Datum', 'datum'], ''),
      title,
      time: pick(s, ['Uhrzeit', 'uhrzeit', 'Time', 'time'], ''),
      location: pick(s, ['Ort', 'ort', 'Location', 'location'], configService.get('church_name', 'St. Ignatius')),
    };
  });

  return limit ? mapped.slice(0, limit) : mapped;
}

// showModal()/close() sind global auf den modal-manager gepatcht (siehe modal-manager.js):
// liefert Backdrop/ESC/Scroll-Lock/Zentrierung + feuert cancel/close-Events. Eigener dashBackdrop entfällt.
function openDialog(dlg, backdrop) {
  if (backdrop) backdrop.hidden = true;
  if (dlg) dlg.showModal();
  document.documentElement.classList.add('dash-modal-open');
}

function closeDialog(dlg, backdrop) {
  if (dlg) dlg.close();
  if (backdrop) backdrop.hidden = true;
  document.documentElement.classList.remove('dash-modal-open');
}

// ============================================================
// VIEW ALL MODAL
// ============================================================

function ensureViewAllDialog() {
  let dlg = document.getElementById('viewAllDialog');
  if (dlg) return dlg;

  dlg = document.createElement('dialog');
  dlg.id = 'viewAllDialog';
  dlg.className = 'dash-dialog';
  dlg.innerHTML = `
    <div class="dash-dialog-hd">
      <div class="dash-dialog-title" id="viewAllTitle">All Duties</div>
      <button class="icon-btn" type="button" id="viewAllCloseBtn" aria-label="Close">×</button>
    </div>
    <div class="dash-dialog-bd" id="viewAllContent" style="max-height: 60vh; overflow-y: auto;">
    </div>
    <div class="dash-dialog-ft">
      <button type="button" id="viewAllDoneBtn" class="btn primary">Done</button>
    </div>
  `;
  document.body.appendChild(dlg);

  // Event listeners
  dlg.querySelector('#viewAllCloseBtn').onclick = () => closeDialog(dlg, document.getElementById('dashBackdrop'));
  dlg.querySelector('#viewAllDoneBtn').onclick = () => closeDialog(dlg, document.getElementById('dashBackdrop'));

  dlg.addEventListener('cancel', (e) => {
    e.preventDefault();
    closeDialog(dlg, document.getElementById('dashBackdrop'));
  });

  return dlg;
}

function showViewAllModal(title, items) {
  const dlg = ensureViewAllDialog();
  const backdrop = document.getElementById('dashBackdrop');
  
  document.getElementById('viewAllTitle').textContent = title;
  
  const content = document.getElementById('viewAllContent');
  
  if (!items.length) {
    content.innerHTML = `<p style="color: var(--dash-text-muted); text-align: center; padding: 20px;">No upcoming items.</p>`;
  } else {
    content.innerHTML = items.map((it) => {
      const date = formatFullDate(it.date);
      const time = formatClock(it.time);
      
      return `
        <div class="service-item">
          <div>
            <div class="service-title">${escapeHtml(it.title)}</div>
            <div class="service-sub">${escapeHtml(it.location || '')}</div>
          </div>
          <span class="service-badge">${escapeHtml(date)}${time ? ' • ' + time : ''}</span>
        </div>
      `;
    }).join('');
  }
  
  openDialog(dlg, backdrop);
}

// ============================================================
// PROFILE DIALOG
// ============================================================

/** „Sending emails“ im Profil: eigenes Google-Konto verbinden/trennen (api/my-gmail.php, google-signin.php). */
async function renderGoogleSendingBox() {
  const box = document.getElementById('googleSendingBox');
  if (!box) return;
  let st = {};
  try { st = await (await fetch('/api/my-gmail.php', { credentials: 'same-origin' })).json(); } catch { /* unten: nicht verbunden */ }
  if (st.configured === false) { box.textContent = 'Not available yet.'; return; }
  box.innerHTML = st.connected
    ? `<span style="color:#15803d">✓ Sending from <b>${escapeHtml(st.email)}</b></span> <button type="button" class="btn ghost small" data-gs="off">Disconnect</button>`
    : st.email
      ? `<span style="color:#b45309">⚠ Connection to ${escapeHtml(st.email)} expired</span> <button type="button" class="btn btn-primary small" data-gs="on">Reconnect Google</button>`
      : st.standard
        ? `<span style="color:#15803d">✓ Sending via the standard account — replies come to you</span> <button type="button" class="btn ghost small" data-gs="on">Use my Google account</button>`
        : `<span style="color:#64748b">Not connected — you can't send emails yet.</span> <button type="button" class="btn btn-primary small" data-gs="on">Connect Google</button>`;
  box.onclick = async (e) => {
    const b = e.target.closest('[data-gs]');
    if (!b) return;
    if (b.dataset.gs === 'on') { location.href = '/api/google-signin.php?action=connect'; return; }
    if (!confirm('Stop sending emails from your Google account? You can connect it again any time.')) return;
    b.disabled = true;
    try {
      const r = await fetch('/api/my-gmail.php', { method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': authService.getCsrfToken?.() || '' },
        body: JSON.stringify({ action: 'disconnect' }) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const after = await r.json().catch(() => ({}));
      const u = authService.getUser();
      if (u) u.gmail = { connected: false, email: null, error: null, standard: !!after.standard };
      if (!after.standard) document.getElementById('admin-email-btn')?.style.setProperty('display', 'none');
      renderGoogleSendingBox();
    } catch (err) { notify.error('Could not disconnect: ' + err.message); b.disabled = false; }
  };
}

function attachProfileDialogHandlers(getProfileCtx) {
  const dlg = document.getElementById('editProfileDialog');
  const backdrop = document.getElementById('dashBackdrop');
  const editBtn = document.getElementById('editProfileBtn');
  const cancelBtn = document.getElementById('cancelEditBtn');
  const xBtn = document.getElementById('dlgCloseBtn');

  // E-Mail-Signatur (src/core/email-signature.js) — beim Öffnen laden, beim Speichern mitspeichern
  let sigEditor = null;
  if (editBtn && dlg) editBtn.onclick = async () => {
    openDialog(dlg, backdrop);
    renderGoogleSendingBox();
    const host = document.getElementById('signatureEditor');
    if (host) {
      try { sigEditor = await (await import('/src/core/email-signature.js')).mountSignatureEditor(host); }
      catch (err) { logger.warn('Dashboard: signature editor', err); }
      const imgInput = document.getElementById('signatureImageInput');
      if (imgInput) imgInput.onchange = async () => { await sigEditor?.addImage(imgInput.files?.[0]); imgInput.value = ''; };
    }
  };
  if (cancelBtn && dlg) cancelBtn.onclick = () => closeDialog(dlg, backdrop);
  if (xBtn && dlg) xBtn.onclick = () => closeDialog(dlg, backdrop);
  if (backdrop && dlg) backdrop.onclick = () => closeDialog(dlg, backdrop);

  // Profilbild-Upload (eigener Endpoint, unabhängig vom Profil-Speichern)
  const photoInput = document.getElementById('profilePhotoInput');
  const photoRemove = document.getElementById('profilePhotoRemove');

  if (photoInput) {
    photoInput.onchange = async () => {
      const f = photoInput.files?.[0];
      photoInput.value = '';
      if (!f) return;
      if (!/^image\/(jpeg|png|webp|gif)$/.test(f.type)) {
        notify.error('Please choose an image (JPEG, PNG, WebP).');
        return;
      }
      if (f.size > 8 * 1024 * 1024) {
        notify.error('Image too large (max. 8 MB).');
        return;
      }
      const fd = new FormData();
      fd.append('photo', f);
      try {
        const res = await fetch('/api/profile-photo.php', { method: 'POST', body: fd, credentials: 'same-origin' });
        const d = await res.json();
        if (!res.ok || !d.ok) throw new Error(d.message || d.error || 'Upload failed');
        const id = getProfileCtx?.()?.benutzerRecordId;
        if (id) {
          _avatarCtx.id = id;
          dataService.updateLocalRecord('Benutzer', id, { ProfilePhoto: d.profile_photo });
        }
        renderAvatar(d.profile_photo);
        renderDialogPhotoPreview(d.profile_photo);
        notify.success('Profile photo updated');
      } catch (err) {
        logger.error('Dashboard: profile photo upload failed', err);
        notify.error(err.message || 'Upload failed');
      }
    };
  }

  if (photoRemove) {
    photoRemove.onclick = async () => {
      try {
        const res = await fetch('/api/profile-photo.php?action=remove', { method: 'POST', credentials: 'same-origin' });
        const d = await res.json();
        if (!res.ok || !d.ok) throw new Error('Remove failed');
        const id = getProfileCtx?.()?.benutzerRecordId;
        if (id) dataService.updateLocalRecord('Benutzer', id, { ProfilePhoto: null });
        renderAvatar(null);
        renderDialogPhotoPreview(null);
        notify.success('Profile photo removed');
      } catch (err) {
        logger.error('Dashboard: profile photo remove failed', err);
        notify.error('Remove failed');
      }
    };
  }

  if (dlg) {
    dlg.addEventListener('cancel', (e) => {
      e.preventDefault();
      closeDialog(dlg, backdrop);
    });
    dlg.addEventListener('close', () => {
      if (backdrop) backdrop.hidden = true;
      document.documentElement.classList.remove('dash-modal-open');
    });
  }

  const form = document.getElementById('editProfileForm');
  if (form) {
    form.onsubmit = async (e) => {
      e.preventDefault();

      const ctx = getProfileCtx?.();
      const benutzerRecordId = ctx?.benutzerRecordId;
      if (!benutzerRecordId) {
        notify.error('Cannot save: Benutzer record not found.');
        logger.error('Dashboard: benutzerRecordId is empty or undefined');
        return;
      }

      const birthdayISO = birthdayCtrl?.getValue() || toISODate(document.getElementById('birthdayInput')?.value || '');
      const addressVal = (document.getElementById('addressInput')?.value || '').trim();
      const phoneVal = (document.getElementById('phoneInput')?.value || '').trim();

      const currentPw = document.getElementById('currentPasswordInput')?.value || '';
      const newPw = (document.getElementById('newPasswordInput')?.value || '').trim();
      const confirmPw = (document.getElementById('confirmPasswordInput')?.value || '').trim();

      if (newPw || confirmPw) {
        // The shortest length comes from the server (PASSWORD_MIN_LENGTH), written into the field by Dashboard.php.
        const problem = checkNewPassword(newPw, confirmPw, document.getElementById('newPasswordInput')?.dataset.minLength);
        if (problem) {
          notify.error(problem);
          return;
        }
      }

      const fields = {};
      if (birthdayISO !== '') fields.Geburtstag = birthdayISO;
      fields.Address = addressVal;
      fields.Phone = phoneVal;

      try {
        // Password: its own endpoint (current password, Argon2id on the server, notice by email).
        // The profile fields below are saved only after it succeeded.
        if (newPw) {
          const pwRes = await fetch('/api/change-password.php', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ currentPassword: currentPw, newPassword: newPw })
          });
          const pwData = await pwRes.json().catch(() => ({}));
          if (!pwRes.ok || !pwData.success) {
            notify.error(pwData.error || 'The password could not be changed.');
            return;
          }
        }

        // WICHTIG: Nutze BenutzerID für die API
        const url = `/api/db-proxy.php?table=Benutzer&id=${benutzerRecordId}`;
        logger.debug('Dashboard: Saving profile to', url, fields);
        
        const response = await fetch(url, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ fields })
        });

        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }

        dataService.updateLocalRecord('Benutzer', benutzerRecordId, fields);
        if (sigEditor) {
          try { await sigEditor.save(); }
          catch (err) { logger.error('Dashboard: signature save failed', err); notify.error('Profile saved, but the signature could not be saved: ' + err.message); return; }
        }

        notify.success(newPw ? 'Profile saved, password changed' : 'Profile saved');
        closeDialog(dlg, backdrop);

        document.getElementById('currentPasswordInput').value = '';
        document.getElementById('newPasswordInput').value = '';
        document.getElementById('confirmPasswordInput').value = '';
      } catch (err) {
        logger.error('Dashboard: Profile save failed', err);
        notify.error('Failed to save profile.');
      }
    };
  }
}

function attachTopButtons() {
  const btnChoirAll = document.getElementById('btnChoirAll');
  const btnCantorAll = document.getElementById('btnCantorAll');

  // View All - öffnet Modal mit kompletter Liste
  if (btnChoirAll) {
    btnChoirAll.onclick = () => showViewAllModal('All Choir Duties', allChoirDuties);
  }
  if (btnCantorAll) {
    btnCantorAll.onclick = () => showViewAllModal('All Cantor Assignments', allCantorDuties);
  }
}

export default async function init() {
  logger.info('Dashboard: Initializing...');

  const user = authService.getUser?.();
  if (!user) {
    setText('headerName', 'Not authenticated');
    setText('headerSubtitle', 'Please log in again.');
    return;
  }

  renderHeaderAndProfile(user);

  let services = [];
  let users = [];
  try {
    [services, users] = await Promise.all([
      dataService.load('Dienste'),
      dataService.load('Benutzer'),
      dataService.load('ChoirMembers'),
      dataService.load('ServiceChoirs'),
      loadServiceMusicians()
    ]);
  } catch (e) {
    logger.error('Dashboard: Failed to load tables', e);
    notify.error('Dashboard: Failed to load data');
  }

  // AvailabilityEndDate aus AppConfig
  availabilityEndDate = configService.get('availability_end') || null;

  if (availabilityEndDate) {
    logger.info(`Dashboard: Filtering duties until ${availabilityEndDate}`);
  }

  // Die Daten kommen als flache Objekte (kein fields-Wrapper bei Share-Links)
  const usersData = users || [];
  
  // FIX: Suche nach Email (eindeutig)
  const userEmail = String(pick(user, ['email', 'Email'], '')).toLowerCase();
  const sessionUserId = String(pick(user, ['id', 'ID'], ''));

  logger.debug('Dashboard: Looking for user with email:', userEmail);

  // Finde den Benutzer-Datensatz über Email
  const profileRow = usersData.find(u => {
    const f = getFields(u);
    const email = String(pick(f, ['Email', 'email', 'E-Mail'], '')).toLowerCase();
    return email === userEmail;
  });

  // FIX: BenutzerID ist die Record-ID für die Ninox API (nicht 'id')
  let benutzerRecordId = '';
  if (profileRow) {
    const f = getFields(profileRow);
    // Bei Share-Link Daten ist BenutzerID die ID, nicht 'id'
    benutzerRecordId = String(pick(f, ['BenutzerID', 'benutzerId', 'id', 'ID'], ''));
    logger.debug('Dashboard: Found user record with BenutzerID:', benutzerRecordId);
  } else {
    logger.warn('Dashboard: Profile row not found for user with email:', userEmail);
  }

  if (profileRow) {
    applyProfileFormValues(getFields(profileRow), user);
  } else {
    applyProfileFormValues({}, user);
  }

  // Build duties - komplette Liste für View All, erste 5 für Anzeige
  allChoirDuties = buildChoirDuties(services, benutzerRecordId, null); // null = kein Limit
  allCantorDuties = buildCantorAssignments(services, user, null);
  
  const choirDuties = allChoirDuties.slice(0, 5);
  const cantorDuties = allCantorDuties.slice(0, 5);

  // Update Button-Text mit Anzahl
  const btnChoirAll = document.getElementById('btnChoirAll');
  const btnCantorAll = document.getElementById('btnCantorAll');
  if (btnChoirAll) btnChoirAll.textContent = `View all (${allChoirDuties.length})`;
  if (btnCantorAll) btnCantorAll.textContent = `View all (${allCantorDuties.length})`;

  // KPIs
  setText('kpiChoir', String(allChoirDuties.length));
  setText('kpiCantor', String(allCantorDuties.length));

  renderList('upcomingServices', choirDuties);
  renderList('cantorAssignments', cantorDuties);

  // Choir-/Cantor-Karten nur zeigen, wenn der User der jeweiligen Musikgruppe
  // angehört (Admins sehen für die Gesamtübersicht weiterhin beides).
  const roleFields = profileRow ? getFields(profileRow) : {};
  const isAdminUser = authService.isAdmin?.() === true;

  // Music Director ist Teil aller Gruppen → keine Duty-Listen, stattdessen Repertoire-Statistik.
  const mdId = configService.get('contact_music_director');
  const isMusicDirector = !!benutzerRecordId && String(benutzerRecordId) === String(mdId);

  if (isMusicDirector) {
    // MD ist in allen Gruppen → keine Duty-Listen, stattdessen die Analytics-Charts hier oben.
    toggleCard('choirDutiesCard', 'kpiChoirBlock', false);
    toggleCard('cantorDutiesCard', 'kpiCantorBlock', false);
    initDashboardCharts();
  } else {
    const showChoir = isAdminUser || isChoirMember(roleFields) || isSectionLeader(roleFields) || isOrganist(roleFields)
      || allChoirDuties.length > 0;   // z. B. Substitute ohne Chor-Flag mit eingetragenen Terminen
    const showCantor = isAdminUser || isKantor(roleFields);
    toggleCard('choirDutiesCard', 'kpiChoirBlock', showChoir);
    toggleCard('cantorDutiesCard', 'kpiCantorBlock', showCantor);
  }

  attachProfileDialogHandlers(() => ({ benutzerRecordId }));
  attachTopButtons();
  initCalendarCard(benutzerRecordId, profileRow ? getFields(profileRow) : {});

  // Admin-only: pending absence requests widget
  if (authService.isAdmin?.()) {
    initPendingAbsencesWidget();
  }
  initJournalDueWidget();
  initAssignedTasksWidget();
  initConcertsWidget();
  initPatronsWidget();
  initScholarsWidget();

  // Charts (für Admins; sonstige User sehen sie nicht da uninteressant).
  // Der Music Director hat sie oben schon bekommen — nicht doppelt.
  if (authService.isAdmin?.() && !isMusicDirector) {
    initDashboardCharts();
  }

  logger.success('Dashboard: Ready');
}

// ============================================================
// PENDING ABSENCES WIDGET (Admin only)
// ============================================================

/**
 * Chor-Journal: Proben/Chormessen von gestern und heute ohne Notiz (api/choir-journal.php?due=1).
 * Nur für Admin / Recht Choir / Section Leader — sonst antwortet die API mit 403 und es bleibt leer.
 */
async function initJournalDueWidget() {
  let due = [];
  try {
    const r = await fetch('/api/choir-journal.php?due=1', { credentials: 'same-origin' });
    if (!r.ok) return;
    due = (await r.json()).due || [];
  } catch { return; }
  document.getElementById('dashboard-journal-due')?.remove();
  if (!due.length) return;
  const anchor = document.querySelector('.dashboard-grid');
  if (!anchor) return;
  const box = document.createElement('section');
  box.id = 'dashboard-journal-due';
  box.className = 'card';
  box.innerHTML = `<div class="card-hd"><div class="card-hd-left"><h2>📝 Choir journal</h2>
      <div class="card-subtitle">How did it go? Add notes while you still remember.</div></div></div>
    <div class="card-bd">${due.map((d, i) => `<div class="service-item" data-jd="${i}" style="cursor:pointer">
      <div><div class="service-title">${escapeHtml(d.title)}</div>
      <div class="service-sub">${escapeHtml(d.choirName)} · ${escapeHtml(formatShortDate(d.date))}${d.time ? ' · ' + escapeHtml(d.time) : ''}</div></div>
      <span class="service-badge">+ Notes</span></div>`).join('')}</div>`;
  anchor.parentNode.insertBefore(box, anchor);
  box.addEventListener('click', async (e) => {
    const row = e.target.closest('[data-jd]');
    if (!row) return;
    const d = due[Number(row.dataset.jd)];
    const { openChoirJournal } = await import('/modules/Choir/ChoirJournal.js');
    openChoirJournal({ id: d.choirId, Name: d.choirName }, d.dienstId);
  });
}

/** Mir zugewiesene, offene Aufgaben anderer (To-Do „Assigned to me“), z. B. Druckaufträge. */
async function initAssignedTasksWidget() {
  let rows = [];
  try {
    const r = await fetch('/api/db-proxy.php?table=ToDo', { credentials: 'same-origin' });
    if (!r.ok) return;
    const d = await r.json();
    rows = (Array.isArray(d) ? d : (d.data || [])).map(x => x.fields || x);
  } catch { return; }
  const uid = String(authService.getUser()?.id || '');
  const mine = rows.filter(t => String(t.AssignedTo || '') === uid && String(t.Owner || '') !== uid && String(t.Status || '').toLowerCase() !== 'done')
    .sort((a, b) => String(a.Until || '9').localeCompare(String(b.Until || '9')));
  document.getElementById('dashboard-assigned-tasks')?.remove();
  if (!mine.length) return;
  const anchor = document.querySelector('.dashboard-grid');
  if (!anchor) return;
  const box = document.createElement('section');
  box.id = 'dashboard-assigned-tasks';
  box.className = 'card';
  box.innerHTML = `<div class="card-hd"><div class="card-hd-left"><h2>☑ My tasks</h2>
      <div class="card-subtitle">${mine.length} open — details and files under To-Do</div></div>
      <div class="card-hd-right"><a class="btn small ghost" href="/?tab=Todo">Open To-Do</a></div></div>
    <div class="card-bd">${mine.slice(0, 6).map(t => `<div class="service-item">
      <div><div class="service-title">${escapeHtml(t.What || '')}</div>
      <div class="service-sub">${t.Until ? 'Due ' + escapeHtml(formatShortDate(String(t.Until).slice(0, 10))) : 'No due date'}</div></div></div>`).join('')}</div>`;
  anchor.parentNode.insertBefore(box, anchor);
}

/** Nächste externe Konzerte (Concerts → Rentals, seit 09.10.2026) mit offenen Punkten — nur der oberste Admin (Superuser). */
async function initConcertsWidget() {
  if (authService.getPermissions?.()?.Superuser !== true) return;
  let list = [];
  try {
    const r = await fetch('/api/concerts.php?action=upcoming', { credentials: 'same-origin' });
    if (!r.ok) return;
    list = (await r.json()).concerts || [];
  } catch { return; }
  document.getElementById('dashboard-concerts')?.remove();
  if (!list.length) return;
  const anchor = document.querySelector('.dashboard-grid');
  if (!anchor) return;
  const box = document.createElement('section');
  box.id = 'dashboard-concerts';
  box.className = 'card';
  box.innerHTML = `<div class="card-hd"><div class="card-hd-left"><h2>🎼 Concerts</h2>
      <div class="card-subtitle">${list.length} upcoming — outside groups using the church</div></div>
      <div class="card-hd-right"><a class="btn small ghost" href="/#/Concerts/rentals">Open Concerts</a></div></div>
    <div class="card-bd">${list.map(c => `<div class="service-item" data-concert="${c.id}" style="cursor:pointer">
      <div><div class="service-title">${escapeHtml(c.OrgName)} — ${escapeHtml(c.Title)}</div>
      <div class="service-sub">${c.Day ? escapeHtml(formatShortDate(c.Day)) : 'No performance date yet'}${c.open.length ? ' · <span style="color:#b45309">' + escapeHtml(c.open.join(', ')) + '</span>' : ' · all set'}</div></div></div>`).join('')}</div>`;
  box.addEventListener('click', (e) => {
    const it = e.target.closest('[data-concert]');
    if (!it) return;
    try { sessionStorage.setItem('concerts.open', it.dataset.concert); } catch { /* egal */ }
    document.querySelector('[data-tab="Concerts"]')?.click();
  });
  anchor.parentNode.insertBefore(box, anchor);
}

/** 💛 Patrons (nur oberster Admin): offene Dankesbriefe und Saison-Stand — api/patrons.php?action=upcoming */
async function initPatronsWidget() {
  if (authService.getPermissions?.()?.Superuser !== true) return;
  let d = null;
  try {
    const r = await fetch('/api/patrons.php?action=upcoming', { credentials: 'same-origin' });
    if (!r.ok) return;
    d = await r.json();
  } catch { return; }
  document.getElementById('dashboard-patrons')?.remove();
  if (!d || !d.unthanked?.length) return;
  const anchor = document.querySelector('.dashboard-grid');
  if (!anchor) return;
  const s = d.summary || {};
  const money = (n) => '$' + Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 0 });
  const box = document.createElement('section');
  box.id = 'dashboard-patrons';
  box.className = 'card';
  box.innerHTML = `<div class="card-hd"><div class="card-hd-left"><h2>💛 Patrons</h2>
      <div class="card-subtitle">${s.unthanked} gift${s.unthanked === 1 ? '' : 's'} awaiting a thank-you · ${money(s.total)} from ${s.patrons} patron${s.patrons === 1 ? '' : 's'} in ${escapeHtml(s.label || '')}</div></div>
      <div class="card-hd-right"><a class="btn small ghost" href="/?tab=Patrons">Open Patrons</a></div></div>
    <div class="card-bd">${d.unthanked.map(g => `<div class="service-item" data-patron-gift="${g.id}" style="cursor:pointer">
      <div><div class="service-title">${escapeHtml(g.name)} — ${money(g.amount)}</div>
      <div class="service-sub">${escapeHtml(formatShortDate(g.day))}</div></div></div>`).join('')}</div>`;
  box.addEventListener('click', () => { document.querySelector('[data-tab="Patrons"]')?.click(); });
  anchor.parentNode.insertBefore(box, anchor);
}

/** 🎓 Scholars (nur oberster Admin): Scholars und Bewerber der laufenden Saison mit offenen Punkten — api/scholars.php?action=upcoming */
async function initScholarsWidget() {
  if (authService.getPermissions?.()?.Superuser !== true) return;
  let d = null;
  try {
    const r = await fetch('/api/scholars.php?action=upcoming', { credentials: 'same-origin' });
    if (!r.ok) return;
    d = await r.json();
  } catch { return; }
  document.getElementById('dashboard-scholars')?.remove();
  if (!d || !d.scholars?.length) return;
  const anchor = document.querySelector('.dashboard-grid');
  if (!anchor) return;
  const active = d.scholars.filter(s => s.Status === 'active').length;
  const box = document.createElement('section');
  box.id = 'dashboard-scholars';
  box.className = 'card';
  box.innerHTML = `<div class="card-hd"><div class="card-hd-left"><h2>🎓 Scholars</h2>
      <div class="card-subtitle">${active} active scholar${active === 1 ? '' : 's'}${d.scholars.length > active ? ` · ${d.scholars.length - active} applicant${d.scholars.length - active === 1 ? '' : 's'}` : ''} in ${escapeHtml(d.season || '')}</div></div>
      <div class="card-hd-right"><a class="btn small ghost" href="/?tab=Scholars">Open Scholars</a></div></div>
    <div class="card-bd">${d.scholars.map(s => `<div class="service-item" data-scholar="${s.id}" style="cursor:pointer">
      <div><div class="service-title">${escapeHtml(s.Name)} — ${escapeHtml(s.StatusLabel)}</div>
      <div class="service-sub">${escapeHtml(s.Program)}${s.Status === 'active' ? ` · ${s.lessons} lesson${s.lessons === 1 ? '' : 's'}${s.lastLesson ? `, last ${escapeHtml(formatShortDate(s.lastLesson))}` : ''}` : ''}${s.open.length ? ' · <span style="color:#b45309">' + escapeHtml(s.open.join(', ')) + '</span>' : ' · all set'}</div></div></div>`).join('')}</div>`;
  box.addEventListener('click', (e) => {
    const it = e.target.closest('[data-scholar]');
    if (!it) return;
    try { sessionStorage.setItem('scholars.open', it.dataset.scholar); } catch { /* egal */ }
    document.querySelector('[data-tab="Scholars"]')?.click();
  });
  anchor.parentNode.insertBefore(box, anchor);
}

async function initPendingAbsencesWidget() {
  try {
    const [absences, users, services] = await Promise.all([
      dataService.load('Absences'),
      dataService.load('Benutzer'),
      dataService.load('Dienste')
    ]);

    const pending = (absences || []).filter(a =>
      String(a.Status || '').toLowerCase() === 'pending'
    );

    // Container platzieren: oberhalb der dashboard-grid
    let container = document.getElementById('dashboard-pending-absences');
    if (!container) {
      const anchor = document.querySelector('.dashboard-grid');
      if (!anchor) return;
      container = document.createElement('section');
      container.id = 'dashboard-pending-absences';
      container.className = 'card pending-absences-card';
      anchor.parentNode.insertBefore(container, anchor);
    }

    if (!pending.length) {
      container.innerHTML = `
        <div class="card-hd">
          <div class="card-hd-left">
            <h2>📨 Absence Requests</h2>
            <div class="card-subtitle">No pending requests</div>
          </div>
        </div>
      `;
      return;
    }

    const userMap = new Map();
    (users || []).forEach(u => userMap.set(String(u.BenutzerID || u.id), u));

    const serviceMap = new Map();
    (services || []).forEach(s => serviceMap.set(String(s.DiensteID || s.id), s));

    // Sort by service date ascending
    pending.sort((a, b) => {
      const sa = serviceMap.get(String(a.DiensteID))?.Datum || '';
      const sb = serviceMap.get(String(b.DiensteID))?.Datum || '';
      return sa.localeCompare(sb);
    });

    const rows = pending.map(a => {
      const u = userMap.get(String(a.BenutzerID));
      const s = serviceMap.get(String(a.DiensteID));
      const name = u ? `${u.Vorname || ''} ${u.Nachname || ''}`.trim() : '—';
      const dateRaw = s?.Datum || '';
      let dateStr = dateRaw;
      if (dateRaw) {
        const formatted = formatDay(dateRaw, { weekday: 'short', month: 'short', day: 'numeric' });
        if (formatted) dateStr = formatted;
      }
      const timeStr = s?.Uhrzeit ? formatClock(s.Uhrzeit) : '';
      const feast = s?.Feast || 'Service';
      const reason = a.Grund || '—';
      const absId = a.AbsencesID || a.id;

      return `
        <div class="pending-absence-row" data-abs-id="${absId}">
          <div class="pa-main">
            <div class="pa-name">${escapeHtml(name)}</div>
            <div class="pa-service">${escapeHtml(feast)} · ${escapeHtml(dateStr)} ${escapeHtml(timeStr)}</div>
            <div class="pa-reason"><em>${escapeHtml(reason)}</em></div>
          </div>
          <div class="pa-actions">
            <button class="btn small primary pa-approve" data-abs-id="${absId}">Approve</button>
            <button class="btn small ghost pa-deny" data-abs-id="${absId}">Deny</button>
          </div>
        </div>
      `;
    }).join('');

    container.innerHTML = `
      <div class="card-hd">
        <div class="card-hd-left">
          <h2>📨 Absence Requests</h2>
          <div class="card-subtitle">${pending.length} pending</div>
        </div>
      </div>
      <div class="card-bd pending-absences-body">${rows}</div>
    `;

    // Event delegation
    if (!container._wired) {
      container._wired = true;
      container.addEventListener('click', async (e) => {
        const approveBtn = e.target.closest('.pa-approve');
        const denyBtn = e.target.closest('.pa-deny');
        if (!approveBtn && !denyBtn) return;

        const absId = (approveBtn || denyBtn).dataset.absId;
        const newStatus = approveBtn ? 'approved' : 'denied';
        const row = container.querySelector(`.pending-absence-row[data-abs-id="${absId}"]`);
        if (row) row.style.opacity = '0.5';

        try {
          const res = await fetch(`/api/db-proxy.php?table=Absences&id=${absId}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ fields: { Status: newStatus } }),
            credentials: 'same-origin'
          });
          if (!res.ok) throw new Error('HTTP ' + res.status);

          // Update local cache
          const abs = dataService.get('Absences') || [];
          const idx = abs.findIndex(a => String(a.AbsencesID || a.id) === String(absId));
          if (idx !== -1) {
            abs[idx] = { ...abs[idx], Status: newStatus };
            dataService.setLocalData('Absences', abs);
          }
          notify.success(`Request ${newStatus}`);
          initPendingAbsencesWidget();
        } catch (err) {
          logger.error('[Dashboard] Absence action failed', err);
          notify.error('Action failed. Please try again.');
          if (row) row.style.opacity = '';
        }
      });
    }
  } catch (e) {
    logger.warn('[Dashboard] Pending absences widget failed', e);
  }
}

async function initDashboardCharts() {
  // Letzte Zeile im Karten-Grid (volle Breite, direkt unter den Karten). Frueher hing die Sektion
  // hinter dem ganzen Modulbereich (#tab-content) — der ist mindestens bildschirmhoch, dazwischen
  // klaffte eine riesige Luecke. Vorhandenen Host wiederverwenden (init darf mehrfach laufen).
  const grid = document.querySelector('.dashboard-grid');
  if (!grid) return;
  let host = grid.querySelector('.md-analytics-host');
  if (!host) {
    host = document.createElement('div');
    host.className = 'md-analytics-host';
    host.id = 'dashboard-charts';
    grid.appendChild(host);
  }
  try {
    const { renderDashboardCharts } = await import('/modules/Dashboard/DashboardCharts.js');
    renderDashboardCharts(host);
  } catch (e) {
    logger.warn('Dashboard charts failed to load', e);
  }
}

// ============================================================
// CALENDAR SUBSCRIPTION CARD
// ============================================================

function getBaseUrl() {
  return window.location.origin;
}

async function initCalendarCard(benutzerRecordId, profileFields) {
  const setupDiv = document.getElementById('calendarSetup');
  const activeDiv = document.getElementById('calendarActive');
  const urlInput = document.getElementById('calendarUrl');
  const card = document.getElementById('calendarCard');
  const header = document.getElementById('calendarCardHeader');
  const badge = document.getElementById('calendarSyncedBadge');
  if (!setupDiv || !activeDiv) return;

  // CalendarToken + CalendarLastAccess are in Share Link data (only present when set)
  const existingToken = pick(profileFields, ['CalendarToken', 'calendarToken'], '');
  const lastAccess = pick(profileFields, ['CalendarLastAccess', 'calendarLastAccess'], '');

  if (existingToken) {
    showCalendarActive(existingToken, urlInput, setupDiv, activeDiv);
    // If already synced at least once, collapse by default and show badge
    if (lastAccess && badge) {
      card.classList.add('collapsed');
      badge.style.display = 'inline-block';
    }
  } else {
    setupDiv.style.display = 'flex';
    activeDiv.style.display = 'none';
  }

  // Accordion toggle
  if (header) {
    header.onclick = () => card.classList.toggle('collapsed');
  }

  // Tab switching
  document.querySelectorAll('.calendar-tab').forEach(tab => {
    tab.onclick = () => {
      document.querySelectorAll('.calendar-tab').forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      const target = tab.dataset.tab;
      document.getElementById('tabGoogle').hidden = (target !== 'google');
      document.getElementById('tabApple').hidden = (target !== 'apple');
    };
  });

  // Enable button
  const btnEnable = document.getElementById('btnEnableCalendar');
  if (btnEnable) {
    btnEnable.onclick = async () => {
      if (!benutzerRecordId) {
        notify.error('Cannot enable calendar: user record not found.');
        return;
      }
      btnEnable.disabled = true;
      btnEnable.textContent = 'Generating...';
      try {
        const token = await requestCalendarToken('enable');
        dataService.updateLocalRecord('Benutzer', benutzerRecordId, { CalendarToken: token });
        showCalendarActive(token, urlInput, setupDiv, activeDiv);
        notify.success('Calendar sync enabled!');
      } catch (err) {
        logger.error('Dashboard: Failed to generate calendar token', err);
        notify.error('Failed to enable calendar sync.');
        btnEnable.disabled = false;
        btnEnable.textContent = 'Enable Calendar Sync';
      }
    };
  }

  // Copy button
  const btnCopy = document.getElementById('btnCopyCalUrl');
  if (btnCopy) {
    btnCopy.onclick = async () => {
      if (urlInput?.value) {
        try {
          await navigator.clipboard.writeText(urlInput.value);
          btnCopy.textContent = 'Copied!';
          setTimeout(() => { btnCopy.textContent = 'Copy'; }, 2000);
        } catch {
          urlInput.select();
          notify.info('Press Ctrl+C to copy');
        }
      }
    };
  }

  // Regenerate button
  const btnRegen = document.getElementById('btnRegenerateCalendar');
  if (btnRegen) {
    btnRegen.onclick = async () => {
      if (!benutzerRecordId) return;
      const { confirm: confirmDialog } = await import('/src/core/confirmDialog.js');
      if (!await confirmDialog({
        title: 'Regenerate Calendar Link',
        message: 'This will invalidate your current calendar link. You will need to re-subscribe in your calendar app.',
        confirmText: 'Regenerate',
        danger: true
      })) return;

      try {
        const token = await requestCalendarToken('regenerate');
        dataService.updateLocalRecord('Benutzer', benutzerRecordId, { CalendarToken: token });
        showCalendarActive(token, urlInput, setupDiv, activeDiv);
        notify.success('Calendar link regenerated!');
      } catch (err) {
        logger.error('Dashboard: Failed to regenerate calendar token', err);
        notify.error('Failed to regenerate link.');
      }
    };
  }
}

function showCalendarActive(token, urlInput, setupDiv, activeDiv) {
  const url = `${getBaseUrl()}/api/calendar-feed.php?token=${token}`;
  if (urlInput) urlInput.value = url;
  setupDiv.style.display = 'none';
  activeDiv.style.display = 'block';
}

/** The calendar token is made on the server (api/calendar-token.php); the browser never picks it. */
async function requestCalendarToken(action) {
  const res = await fetch('/api/calendar-token.php', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.success || !data.token) throw new Error(data.error || `HTTP ${res.status}`);
  return data.token;
}