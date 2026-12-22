/**
 * /src/core/event-bus.js
 * Zentrales Event-System für App-weite Kommunikation
 * 
 * Nutzung:
 * import { eventBus, EVENTS } from '/src/core/event-bus.js';
 * 
 * // Listener registrieren
 * eventBus.on(EVENTS.AUTH_LOGIN, (data) => { ... });
 * 
 * // Event auslösen
 * eventBus.emit(EVENTS.AUTH_LOGIN, { user: userData });
 * 
 * // Einmal-Listener
 * eventBus.once(EVENTS.DATA_LOADED, (data) => { ... });
 */

import { logger } from './logger.js';

/**
 * Vordefinierte Event-Namen
 */
export const EVENTS = {
  // Auth Events
  AUTH_LOGIN: 'auth:login',
  AUTH_LOGOUT: 'auth:logout',
  AUTH_SESSION_EXPIRED: 'auth:sessionExpired',

  // Data Events
  DATA_LOADING: 'data:loading',
  DATA_LOADED: 'data:loaded',
  DATA_ERROR: 'data:error',
  DATA_UPDATED: 'data:updated',
  DATA_STALE: 'data:stale',   // a table could not be downloaded, { table }

  // UI Events
  TAB_CHANGED: 'tab:changed',
  MODAL_OPENED: 'modal:opened',
  MODAL_CLOSED: 'modal:closed',

  // Module Events
  MODULE_LOADED: 'module:loaded',
  MODULE_UNLOADED: 'module:unloaded',

  // Notification Events
  NOTIFY_SUCCESS: 'notify:success',
  NOTIFY_ERROR: 'notify:error',
  NOTIFY_WARNING: 'notify:warning',
  NOTIFY_INFO: 'notify:info'
};

class EventBus {
  constructor() {
    this.listeners = new Map();
  }

  /**
   * Registriere Event-Listener
   * @param {string} event - Event-Name
   * @param {function} callback - Callback-Funktion
   * @returns {function} Unsubscribe-Funktion
   */
  on(event, callback) {
    if (!this.listeners.has(event)) {
      this.listeners.set(event, new Set());
    }
    this.listeners.get(event).add(callback);

    logger.debug(`EventBus: Listener added for "${event}"`);

    // Return unsubscribe function
    return () => this.off(event, callback);
  }

  /**
   * Registriere Einmal-Listener
   * @param {string} event - Event-Name
   * @param {function} callback - Callback-Funktion
   */
  once(event, callback) {
    const wrapper = (data) => {
      this.off(event, wrapper);
      callback(data);
    };
    this.on(event, wrapper);
  }

  /**
   * Entferne Event-Listener
   * @param {string} event - Event-Name
   * @param {function} callback - Callback-Funktion
   */
  off(event, callback) {
    if (this.listeners.has(event)) {
      this.listeners.get(event).delete(callback);
      logger.debug(`EventBus: Listener removed for "${event}"`);
    }
  }

  /**
   * Löse Event aus
   * @param {string} event - Event-Name
   * @param {*} data - Event-Daten
   */
  emit(event, data) {
    logger.debug(`EventBus: Emitting "${event}"`, data);

    if (this.listeners.has(event)) {
      this.listeners.get(event).forEach(callback => {
        try {
          callback(data);
        } catch (error) {
          logger.error(`EventBus: Error in listener for "${event}"`, error);
        }
      });
    }
  }

  /**
   * Entferne alle Listener für ein Event
   * @param {string} event - Event-Name (optional, wenn leer werden ALLE entfernt)
   */
  clear(event = null) {
    if (event) {
      this.listeners.delete(event);
      logger.debug(`EventBus: Cleared listeners for "${event}"`);
    } else {
      this.listeners.clear();
      logger.debug('EventBus: Cleared ALL listeners');
    }
  }

  /**
   * Debug: Zeige alle registrierten Listener
   */
  debug() {
    const summary = {};
    this.listeners.forEach((callbacks, event) => {
      summary[event] = callbacks.size;
    });
    logger.table(summary);
    return summary;
  }
}

export const eventBus = new EventBus();
export default eventBus;
