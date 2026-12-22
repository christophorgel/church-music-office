/**
 * /src/core/editing-presence.js
 *
 * "Anna also has this open": while a dialog for a record is open, this tab is announced to the
 * WebSocket server (websocket-service.js → src/server/editing-registry.js), and the dialog shows
 * who else has the same record open. It is a hint, nothing is locked. What actually keeps two
 * people from overwriting each other is the check on save (src/core/save-conflict.js). Without
 * a WebSocket connection there is simply no hint.
 *
 * The server tells who is on a record only to those who have announced the same record, and
 * only for services and archive works, which every signed-in user can read.
 */

import { eventBus } from './event-bus.js';
import { wsService } from './websocket-service.js';
import { dataService } from './data-service.js';
import { authService } from './auth-service.js';

/** "Anna Tester", "Anna Tester and Ben Tester", "Anna Tester, Ben Tester and 2 others". */
export function listNames(names) {
  if (names.length <= 1) return names[0] || '';
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  if (names.length === 3) return `${names[0]}, ${names[1]} and ${names[2]}`;
  return `${names[0]}, ${names[1]} and ${names.length - 2} others`;
}

/** The sentence for the dialog, or '' when nobody else is there. */
export function presenceText(names) {
  if (!names.length) return '';
  return `${listNames(names)} also ${names.length === 1 ? 'has' : 'have'} this open`;
}

function nameOf(userId) {
  const user = (dataService.get('Benutzer') || []).find(u => String(u.id ?? u.BenutzerID) === String(userId));
  const name = user ? `${user.Vorname || ''} ${user.Nachname || ''}`.trim() : '';
  return name || 'Someone';
}

/**
 * Announces the record and shows who else has it open in `host` (an element at the top of the
 * dialog; it gets a line of text, or nothing). Returns a function that ends both, to be called
 * when the dialog closes.
 */
export function showWhoElseIsHere(table, id, host) {
  const myId = String(authService.getUser()?.id ?? '');
  let line = null;

  const paint = (users) => {
    const text = presenceText(users.filter(u => String(u) !== myId).map(nameOf));
    if (!text) { line?.remove(); line = null; return; }
    if (!line) {
      line = document.createElement('div');
      line.className = 'editing-presence';
      line.setAttribute('role', 'status');
      host.prepend(line);
    }
    line.textContent = `👥 ${text}`;
  };

  const off = eventBus.on('ws:editing:changed', (p = {}) => {
    if (p.table === table && String(p.id) === String(id)) paint(p.users || []);
  });
  // Connection lost: whoever was shown may be long gone. The list comes again on reconnect.
  const offDown = eventBus.on('ws:disconnect', () => paint([]));
  wsService.startEditing(table, id);

  return () => {
    off?.();
    offDown?.();
    wsService.stopEditing(table, id);
    line?.remove();
    line = null;
  };
}
