/**
 * /src/core/websocket-service.js
 *
 * Verbindet sich nach Login mit dem Church-WebSocket-Server, hört auf:
 *  - `data:changed` → emittet eventBus 'ws:data:changed'
 *  - `app:updated`  → emittet eventBus 'app:updated' (app.js laedt die Seite neu, Session bleibt)
 *  - `editing:changed` → eventBus 'ws:editing:changed' (who has a record open in a dialog,
 *    see startEditing/stopEditing and src/core/editing-presence.js)
 *
 * Die Socket.io-Lib wird dynamisch geladen (vom WS-Server selbst gehostet).
 */

import { logger } from './logger.js';
import { eventBus } from './event-bus.js';

const REGISTER_EVERY_MS = 20 * 60 * 1000;

class WebSocketService {
  constructor() {
    this.socket = null;
    this.connected = false;
    this._scriptLoaded = false;
    // "Table:id" → { table, id } of the records this tab has open in a dialog. Announced again
    // after every (re)connect: the server forgets a connection's records when it drops.
    this._editing = new Map();
    this._userId = null;
    this._token = '';          // api/ws-token.php: "<expires>.<mac>", renewed by the heartbeat
    this._registeredAt = 0;    // when (this browser's clock, ms) the server was last given a token
    this._registeredAs = null; // the user it was given for
    this._leaveKey = null;     // from the server, for the goodbye beacon
  }

  _register() {
    if (!this.connected || !this._userId) return;
    this.socket.emit('register', { userId: this._userId, token: this._token });
    this._registeredAt = Date.now();
    this._registeredAs = this._userId;
  }

  /**
   * A fresh token from the heartbeat. The server is given one every REGISTER_EVERY_MS, well
   * before the one it has runs out (an hour, api/ws-token.php), not every time: it only needs
   * to know that this tab is still signed in. Measured on this browser's clock alone, the
   * expiry in the token is the server's time and a browser clock can be off by more than that.
   */
  refreshToken(token) {
    if (!token) return;
    this._token = token;
    if (this.connected && Date.now() - this._registeredAt >= REGISTER_EVERY_MS) {
      this._register();
      this._announceEditing();
    }
  }

  /** This tab opened a dialog for the record: tell the others who have it open. */
  startEditing(table, id) {
    this._editing.set(`${table}:${id}`, { table, id });
    if (this.connected) this.socket.emit('editing:start', { table, id });
  }

  /** The dialog for the record was closed. */
  stopEditing(table, id) {
    if (!this._editing.delete(`${table}:${id}`)) return;
    if (this.connected) this.socket.emit('editing:stop', { table, id });
  }

  _announceEditing() {
    if (!this.connected) return;
    for (const rec of this._editing.values()) this.socket.emit('editing:start', rec);
  }

  async _loadScript() {
    if (this._scriptLoaded || typeof window.io === 'function') {
      this._scriptLoaded = true;
      return;
    }
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = '/church-ws/socket.io/socket.io.js';
      s.async = true;
      s.onload = () => { this._scriptLoaded = true; resolve(); };
      s.onerror = () => reject(new Error('socket.io.js konnte nicht geladen werden'));
      document.head.appendChild(s);
    });
  }

  async connect(userId, token) {
    this._userId = userId;
    this._token = token || this._token;
    if (this.connected) {
      /* Still connected from before, and now for someone else (a session ended and another
         person signed in on this page): the server has to know, or it keeps showing the
         first one on every record that is opened here. */
      if (String(this._registeredAs) !== String(userId)) {
        this._editing.clear();
        this._register();
      }
      return;
    }
    try {
      await this._loadScript();
      // Polling-only: Plesk's Standard-nginx-Config reicht den WebSocket-
      // Upgrade-Header nicht durch, Sec-WebSocket-* fliegt verloren →
      // 400 vom nginx. Long-Polling läuft sauber durch und ist für
      // unser Notify-Volumen ausreichend.
      this.socket = window.io({
        path: '/church-ws/socket.io',
        transports: ['polling'],
        upgrade: false,
        withCredentials: true,
        reconnection: true,
        reconnectionDelay: 1000,
        reconnectionDelayMax: 10000,
      });

      this.socket.on('connect', () => {
        this.connected = true;
        logger.info('[WS] connected', this.socket.id);
        this._register();
        this._announceEditing();
        eventBus.emit('ws:connect');
      });

      this.socket.on('disconnect', (reason) => {
        this.connected = false;
        logger.warn('[WS] disconnected:', reason);
        eventBus.emit('ws:disconnect');
      });

      this.socket.on('data:changed', (payload) => {
        logger.debug('[WS] data:changed', payload);
        eventBus.emit('ws:data:changed', payload);
      });

      this.socket.on('editing:changed', (payload) => {
        eventBus.emit('ws:editing:changed', payload);
      });
      this.socket.on('editing:ready', ({ leaveKey } = {}) => { this._leaveKey = leaveKey || null; });

      /* Tab closed or left: the socket (long-polling) cannot be relied on to say so in time,
         a beacon can. Coming back from the back/forward cache, the open dialogs are announced
         again. */
      if (!this._pageListeners) {
        this._pageListeners = true;
        window.addEventListener('pagehide', () => {
          if (this._editing.size && this._leaveKey) {
            try { navigator.sendBeacon(`/church-ws/leave?key=${encodeURIComponent(this._leaveKey)}`); } catch {}
          }
        });
        window.addEventListener('pageshow', (e) => { if (e.persisted) this._announceEditing(); });
      }

      this.socket.on('app:updated', (payload) => {
        // Nur das Event emitten — Cache-Clear und Reload
        // erledigt app.js. Verhindert dass mehrere
        // Handler gleichzeitig location.replace triggern.
        logger.info('[WS] app:updated', payload);
        eventBus.emit('app:updated', payload);
      });
    } catch (e) {
      logger.warn('[WS] connect failed (Echtzeit-Sync deaktiviert):', e?.message);
    }
  }

  disconnect() {
    if (this.socket) { try { this.socket.disconnect(); } catch {} this.socket = null; }
    this.connected = false;
    this._editing.clear();
    this._leaveKey = null;
    this._registeredAt = 0;
    this._registeredAs = null;
  }
}

export const wsService = new WebSocketService();
export default wsService;
