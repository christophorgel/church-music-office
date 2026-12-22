/**
 * /src/core/notifications.js
 * Zentrales Notification-System
 * 
 * Nutzung:
 * import { notify } from '/src/core/notifications.js';
 * 
 * notify.success('Saved successfully!');
 * notify.error('An error occurred');
 * notify.info('FYI...');
 * notify.warning('Please note...');
 */

// ============================================================
// INITIALIZATION
// ============================================================

let notificationContainer = null;

function initContainer() {
  if (notificationContainer) { placeContainer(); return; }
  
  notificationContainer = document.getElementById('notification-container');
  
  if (!notificationContainer) {
    notificationContainer = document.createElement('div');
    notificationContainer.id = 'notification-container';
    document.body.appendChild(notificationContainer);
  }
  placeContainer();
}

// Oben rechts direkt unter der App-Kopfleiste (nicht mehr unten rechts, wo die Meldungen
// haeufig Speichern-/Aktions-Knoepfe verdeckt haben).
function placeContainer() {
  // Direkt an die Unterkante der Topbar. Sichtbare Pixel (getBoundingClientRect) durch den
  // UI-Zoom teilen (html { zoom: 0.85 }), weil style.top in Layout-Pixeln gilt.
  const bar = document.querySelector('.app-topbar') || document.querySelector('.app-header');
  const zoom = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
  const bottom = bar ? bar.getBoundingClientRect().bottom : 0;
  notificationContainer.style.top = `${bottom > 0 ? Math.round(bottom / zoom) + 4 : 8}px`;
}

// ============================================================
// NOTIFICATION TYPES
// ============================================================

const TYPES = {
  success: {
    icon: '✓',
    color: '#166534',
    bgColor: '#dcfce7',
    borderColor: '#22c55e'
  },
  error: {
    icon: '✕',
    color: '#991b1b',
    bgColor: '#fee2e2',
    borderColor: '#ef4444'
  },
  info: {
    icon: 'ℹ',
    color: '#1e40af',
    bgColor: '#dbeafe',
    borderColor: '#3b82f6'
  },
  warning: {
    icon: '⚠',
    color: '#92400e',
    bgColor: '#fef3c7',
    borderColor: '#f59e0b'
  }
};

// ============================================================
// CREATE NOTIFICATION
// ============================================================

// Eine Handlung = eine Meldung (Nutzerwunsch 28.09.2026): Kommt innerhalb von COALESCE_MS nach der
// letzten Meldung noch eine, wird die bestehende ersetzt statt eine weitere daruntergestapelt.
// Rangfolge: ein Fehler wird nie von einer spaeteren Erfolgs-/Info-Meldung ueberschrieben.
const COALESCE_MS = 1500;
const RANK = { info: 0, success: 1, warning: 2, error: 3 };
let lastNote = null;   // { el, type, at }

function applyLook(el, type, message) {
  const config = TYPES[type] || TYPES.info;
  el.className = `notification notification-${type}`;
  el.style.background = config.bgColor;
  el.style.color = config.color;
  el.style.border = `1px solid ${config.borderColor}`;
  el.style.borderLeft = `4px solid ${config.borderColor}`;
  el.querySelector('.notification-icon').textContent = config.icon;
  el.querySelector('.notification-text').textContent = message;
}

function createNotification(message, type = 'info', duration = 4000) {
  initContainer();

  const now = Date.now();
  if (lastNote && lastNote.el.isConnected && !lastNote.el.dataset.removing && now - lastNote.at < COALESCE_MS) {
    const el = lastNote.el;
    if ((RANK[type] ?? 0) >= (RANK[lastNote.type] ?? 0)) {
      applyLook(el, type, message);
      lastNote.type = type;
      clearTimeout(el.timeoutId);
      el.timeoutId = setTimeout(() => removeNotification(el), duration);
    }
    lastNote.at = now;
    return el;
  }

  const config = TYPES[type] || TYPES.info;
  
  // Create notification element
  const notification = document.createElement('div');
  notification.className = `notification notification-${type}`;
  notification.style.cssText = `
    position: relative;
    background: ${config.bgColor};
    color: ${config.color};
    border: 1px solid ${config.borderColor};
    border-left: 4px solid ${config.borderColor};
    border-radius: 8px;
    padding: 14px 18px;
    margin: 10px 0;
    max-width: 380px;
    min-width: 280px;
    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.1);
    display: flex;
    align-items: center;
    gap: 12px;
    font-weight: 500;
    font-size: 14px;
    animation: slideInRight 0.3s ease-out;
  `;
  
  // Icon
  const icon = document.createElement('span');
  icon.className = 'notification-icon';
  icon.textContent = config.icon;
  icon.style.cssText = `
    font-size: 18px;
    min-width: 24px;
    text-align: center;
    font-weight: bold;
  `;
  
  // Message
  const messageEl = document.createElement('span');
  messageEl.className = 'notification-text';
  messageEl.textContent = message;
  messageEl.style.flex = '1';
  
  // Close Button
  const closeBtn = document.createElement('button');
  closeBtn.textContent = '×';
  closeBtn.style.cssText = `
    background: none;
    border: none;
    color: inherit;
    cursor: pointer;
    font-size: 20px;
    padding: 0;
    margin: 0 0 0 8px;
    opacity: 0.5;
    transition: opacity 0.2s;
    line-height: 1;
  `;
  closeBtn.onmouseover = () => closeBtn.style.opacity = '1';
  closeBtn.onmouseout = () => closeBtn.style.opacity = '0.5';
  closeBtn.onclick = () => removeNotification(notification);
  
  // Assemble
  notification.appendChild(icon);
  notification.appendChild(messageEl);
  notification.appendChild(closeBtn);
  
  // Add to container
  notificationContainer.appendChild(notification);
  
  // Auto-remove after duration
  const timeoutId = setTimeout(() => {
    removeNotification(notification);
  }, duration);
  
  notification.timeoutId = timeoutId;
  lastNote = { el: notification, type, at: now };
  
  return notification;
}

// ============================================================
// REMOVE NOTIFICATION
// ============================================================

function removeNotification(element) {
  if (!element) return;
  
  if (element.timeoutId) {
    clearTimeout(element.timeoutId);
  }
  element.dataset.removing = '1';
  
  element.style.animation = 'slideOutRight 0.3s ease-out forwards';
  
  setTimeout(() => {
    if (element.parentNode) {
      element.parentNode.removeChild(element);
    }
  }, 300);
}

// ============================================================
// PUBLIC API
// ============================================================

export const notify = {
  success: (message, duration = 4000) => createNotification(message, 'success', duration),
  error: (message, duration = 6000) => createNotification(message, 'error', duration),
  info: (message, duration = 3000) => createNotification(message, 'info', duration),
  warning: (message, duration = 5000) => createNotification(message, 'warning', duration),
  
  clearAll: () => {
    if (!notificationContainer) return;
    const notifications = notificationContainer.querySelectorAll('.notification');
    notifications.forEach(n => removeNotification(n));
  }
};

// ============================================================
// ADD STYLES TO HEAD
// ============================================================

if (!document.getElementById('notification-styles')) {
  const style = document.createElement('style');
  style.id = 'notification-styles';
  style.textContent = `
    @keyframes slideInRight {
      from {
        opacity: 0;
        transform: translateX(100%);
      }
      to {
        opacity: 1;
        transform: translateX(0);
      }
    }
    
    @keyframes slideOutRight {
      from {
        opacity: 1;
        transform: translateX(0);
      }
      to {
        opacity: 0;
        transform: translateX(100%);
      }
    }
    
    #notification-container {
      position: fixed;
      top: 20px;
      right: 20px;
      z-index: 10000;
      display: flex;
      flex-direction: column;
      gap: 8px;
      pointer-events: none;
    }
    
    #notification-container .notification {
      pointer-events: all;
    }
  `;
  document.head.appendChild(style);
}

export default notify;
