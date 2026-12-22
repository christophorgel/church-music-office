/**
 * /src/core/reminders.js
 *
 * Bell-Icon im Header: zeigt unread Reminders, Dropdown mit Liste,
 * Klick → markiert als read + öffnet ggf. den Link.
 *
 * Polling alle 60s (oder beim ws:data:changed Event von Reminders-Tabelle).
 */

import { logger } from './logger.js';
import { eventBus } from './event-bus.js';
import { parseInstant, formatInstant } from './parish-time.js';

let _interval = null;

export function initReminders() {
  const bell = document.getElementById('reminders-bell');
  if (!bell) return;

  bell.style.display = '';

  bell.addEventListener('click', async (e) => {
    e.stopPropagation();
    bell.classList.toggle('open');
    if (bell.classList.contains('open')) {
      // Einmal auf die Glocke klicken markiert alle neuen Nachrichten als gelesen.
      if (bell.classList.contains('has-unread')) {
        await markAllRead();
        updateBadge(0);
      }
      loadAll();
    }
  });
  document.addEventListener('click', (e) => {
    if (!bell.contains(e.target)) bell.classList.remove('open');
  });

  loadUnread();
  if (_interval) clearInterval(_interval);
  _interval = setInterval(loadUnread, 60000);

  // Realtime-Update bei WS-Notify
  eventBus.on('ws:data:changed', ({ table }) => {
    if (table === 'Reminders') loadUnread();
  });
}

async function markAllRead() {
  try { await fetch('/api/reminders.php?all=1', { method: 'PUT' }); }
  catch (e) { logger.warn('[reminders] mark-all-read failed', e); }
}

async function loadUnread() {
  try {
    const r = await fetch('/api/reminders.php?unread=1');
    if (!r.ok) return;
    const data = await r.json();
    updateBadge(data.count || 0);
  } catch {}
}

async function loadAll() {
  const dropdown = document.getElementById('reminders-dropdown');
  if (!dropdown) return;
  dropdown.innerHTML = '<div class="reminders-empty">Loading…</div>';
  try {
    const r = await fetch('/api/reminders.php');
    const data = await r.json();
    const rows = data.rows || [];
    if (!rows.length) {
      dropdown.innerHTML = '<div class="reminders-empty">No notifications</div>';
      return;
    }
    dropdown.innerHTML = rows.map(item => `
      <div class="reminder-item ${item.is_read ? 'is-read' : ''}" data-id="${item.id}" data-link="${escape(item.link || '')}">
        <div class="reminder-item-title">${escape(item.title || '')}</div>
        ${item.body ? `<div class="reminder-item-body">${escape(item.body)}</div>` : ''}
        <div class="reminder-item-time">${formatTime(item.created_at)}</div>
      </div>
    `).join('');

    dropdown.querySelectorAll('.reminder-item').forEach(div => {
      div.addEventListener('click', async () => {
        const id = +div.dataset.id;
        // Mark read
        await fetch(`/api/reminders.php?id=${id}`, { method: 'PUT' });
        div.classList.add('is-read');
        loadUnread();
        // Open link if any
        const link = div.dataset.link;
        if (link) location.assign(link);
      });
    });
  } catch (e) {
    dropdown.innerHTML = `<div class="reminders-empty">Error: ${escape(e.message)}</div>`;
  }
}

function updateBadge(count) {
  const bell = document.getElementById('reminders-bell');
  const badge = document.getElementById('reminders-bell-badge');
  if (!bell || !badge) return;
  badge.textContent = count > 99 ? '99+' : String(count);
  bell.classList.toggle('has-unread', count > 0);
}

function formatTime(iso) {
  if (!iso) return '';
  const d = parseInstant(iso);
  if (!d) return '';
  const now = Date.now();
  const diff = (now - d.getTime()) / 1000;
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff/60)} min ago`;
  if (diff < 86400) return `${Math.floor(diff/3600)} h ago`;
  return formatInstant(d, { month: 'numeric', day: 'numeric', year: 'numeric' });
}

function escape(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
