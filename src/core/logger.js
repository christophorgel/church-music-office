/**
 * /src/core/logger.js
 * Zentrales Logging-System mit Konsolen-Ausgabe
 * 
 * Nutzung:
 * import { logger } from '/src/core/logger.js';
 * 
 * logger.info('Message');
 * logger.warn('Warning');
 * logger.error('Error');
 * logger.debug('Debug info');
 * logger.group('Group title');
 * logger.groupEnd();
 */

import { CONFIG } from './config.js';
import { formatInstant } from './parish-time.js';

const COLORS = {
  info: '#3b82f6',    // Blue
  warn: '#f59e0b',    // Orange
  error: '#ef4444',   // Red
  debug: '#8b5cf6',   // Purple
  success: '#10b981', // Green
  group: '#6366f1'    // Indigo
};

class Logger {
  constructor() {
    this.enabled = CONFIG.app.debug;
    this.prefix = '[CHURCH]';
  }

  /**
   * Formatierte Ausgabe
   */
  #format(level, msg, data) {
    const color = COLORS[level] || COLORS.info;
    const timestamp = formatInstant(new Date(), { hour: 'numeric', minute: '2-digit', second: '2-digit' });   // parish clock, like everything else
    
    if (data !== undefined) {
      console.log(
        `%c${this.prefix}%c [${timestamp}] ${msg}`,
        `color: ${color}; font-weight: bold;`,
        'color: inherit;',
        data
      );
    } else {
      console.log(
        `%c${this.prefix}%c [${timestamp}] ${msg}`,
        `color: ${color}; font-weight: bold;`,
        'color: inherit;'
      );
    }
  }

  info(msg, data) {
    if (!this.enabled) return;
    this.#format('info', msg, data);
  }

  warn(msg, data) {
    if (!this.enabled) return;
    console.warn(
      `%c${this.prefix} WARN%c ${msg}`,
      `color: ${COLORS.warn}; font-weight: bold;`,
      'color: inherit;',
      data || ''
    );
  }

  error(msg, data) {
    // Errors werden IMMER geloggt
    console.error(
      `%c${this.prefix} ERROR%c ${msg}`,
      `color: ${COLORS.error}; font-weight: bold;`,
      'color: inherit;',
      data || ''
    );
  }

  debug(msg, data) {
    if (!this.enabled) return;
    this.#format('debug', msg, data);
  }

  success(msg, data) {
    if (!this.enabled) return;
    console.log(
      `%c${this.prefix} ✓%c ${msg}`,
      `color: ${COLORS.success}; font-weight: bold;`,
      'color: inherit;',
      data || ''
    );
  }

  group(title) {
    if (!this.enabled) return;
    console.group(
      `%c${this.prefix} ${title}`,
      `color: ${COLORS.group}; font-weight: bold;`
    );
  }

  groupEnd() {
    if (!this.enabled) return;
    console.groupEnd();
  }

  table(data) {
    if (!this.enabled) return;
    console.table(data);
  }

  /**
   * Performance Timer
   */
  time(label) {
    if (!this.enabled) return;
    console.time(`${this.prefix} ${label}`);
  }

  timeEnd(label) {
    if (!this.enabled) return;
    console.timeEnd(`${this.prefix} ${label}`);
  }
}

export const logger = new Logger();
export default logger;
