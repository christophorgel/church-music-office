/**
 * /src/components/modal-manager.js
 * Zentrales Modal-Management mit Scroll-Lock
 */

import { logger } from '/src/core/logger.js';

// Laufende Nummer für „was wurde zuletzt geöffnet" — gemeinsam für Manager-Modale
// und die per bindEscapeClose() angemeldeten Overlays, damit ESC immer das
// oberste (zuletzt geöffnete) Fenster schließt.
let openSeq = 0;

class ModalManager {
  constructor() {
    this.stack = [];
    this.baseZIndex = 1000;
    this.zIndexStep = 10;
    this.backdrop = null;
    this.scrollPosition = 0; // Speicher für Scroll-Pos
    this.init();
  }

  init() {
    this.createBackdrop();

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') this.closeTop();
    });

    // Eingaben in einem offenen Modal merken → beim Neuladen/Verlassen fragt der Browser
    // „Änderungen verwerfen?". Der Merker hängt am Stack-Eintrag und verschwindet mit dem
    // Schließen (Senden/Speichern/Abbrechen). Modale mit Auto-Save: { warnOnUnload: false }.
    document.addEventListener('input', (e) => {
      for (let i = this.stack.length - 1; i >= 0; i--) {
        if (this.stack[i].element.contains(e.target)) { this.stack[i].dirty = true; return; }
      }
    }, true);

    window.addEventListener('beforeunload', (e) => {
      if (!this.stack.some(c => c.dirty && c.options.warnOnUnload !== false)) return;
      e.preventDefault();
      e.returnValue = '';   // ältere Chrome/Safari brauchen returnValue für den Dialog
    });

    this.backdrop.addEventListener('click', () => {
      if (this.stack.length > 0) {
        const top = this.stack[this.stack.length - 1];
        if (top.options.closeOnBackdrop) {
          this.close(top.element);
        }
      }
    });

    // Bei Größenänderung das oberste Modal neu in den sichtbaren Bereich rücken.
    window.addEventListener('resize', () => {
      // Gestapelte Modale von unten nach oben neu auf ihren Vorgaenger ausrichten
      for (const c of this.stack) if (c.anchorEl) this.anchorTo(c.element, c.anchorEl);
      const top = this.stack[this.stack.length - 1];
      if (top) this.clampIntoView(top.element);
    });
  }

  // Sicherheitsnetz: ein (zu hohes / mittig zentriertes) Modal darf nie oben aus dem
  // Viewport ragen. Sitzt die Oberkante über dem Rand, nach unten korrigieren; ragt es
  // dann unten raus, Höhe deckeln + intern scrollen lassen.
  clampIntoView(element) {
    if (!element || !element.isConnected) return;
    const M = 10;
    const vh = window.innerHeight;
    // Box-Modale werden direkt korrigiert (position:fixed). Echte Overlay-Zentrier-Container
    // (flex mit align+justify center) NICHT — deren Box wird über Stacking + box-max-height begrenzt.
    const cs = getComputedStyle(element);
    // Overlay-Container (fixed, füllen die Content-Fläche bzw. den Viewport und
    // zentrieren/positionieren ihre Box selbst per Flex) NICHT anfassen — sonst
    // hält der Manager das Overlay für ein Box-Modal und verschiebt/deckelt den
    // Vollbild-Hintergrund. Erkennung: flex-Container, der bis zum rechten und
    // unteren Viewport-Rand reicht (components.css: inset 0, align-items flex-start
    // + 4vh Padding — früher `safe center`, deshalb zusätzlich der Flex-Check).
    const r0 = element.getBoundingClientRect();
    const fillsViewport = r0.right >= window.innerWidth - 1 && r0.bottom >= vh - 1 && r0.top <= 1;
    const isCenteringOverlay = cs.display === 'flex'
        && (fillsViewport || (/center/.test(cs.alignItems) && /center/.test(cs.justifyContent)));
    if (isCenteringOverlay) return;
    const target = element;

    // Auf den Ausgangs-top zurücksetzen, dann frisch messen.
    if (!('mmTopBeforeClamp' in target.dataset)) target.dataset.mmTopBeforeClamp = target.style.top || '';
    target.style.top = target.dataset.mmTopBeforeClamp;
    target.style.removeProperty('max-height');
    target.style.removeProperty('overflow-y');

    const r = target.getBoundingClientRect();
    if (!r.height) return;
    const base = parseFloat(getComputedStyle(target).top) || 0;

    if (r.height > vh - 2 * M) {
      // Höher als der Viewport → oben anheften, Höhe deckeln, intern scrollen.
      target.style.setProperty('top', (base + (M - r.top)) + 'px', 'important');
      target.style.setProperty('max-height', (vh - 2 * M) + 'px', 'important');
      target.style.setProperty('overflow-y', 'auto', 'important');
    } else if (r.top < M) {
      target.style.setProperty('top', (base + (M - r.top)) + 'px', 'important');   // oben raus → runter
    } else if (r.bottom > vh - M) {
      target.style.setProperty('top', (base - (r.bottom - (vh - M))) + 'px', 'important'); // unten raus → hoch
    }
  }

  createBackdrop() {
    if (document.getElementById('modal-backdrop')) return;
    
    this.backdrop = document.createElement('div');
    this.backdrop.id = 'modal-backdrop';
    this.backdrop.style.cssText = `
        position: fixed;
        top: 0; left: 0; width: 100%; height: 100%;
        background: rgba(0,0,0,0.6);
        backdrop-filter: blur(4px);
        z-index: 900;
        display: none; 
        opacity: 0;
        transition: opacity 0.2s;
    `;
    document.body.appendChild(this.backdrop);
  }

  open(modal, options = {}) {
    const element = typeof modal === 'string' ? document.getElementById(modal) : modal;
    if (!element) return null;

    const existingIndex = this.stack.findIndex(m => m.element === element);
    if (existingIndex > -1) {
        this.stack.splice(existingIndex, 1);
    }

    const config = {
      element,
      options: { closeOnBackdrop: true, closeOnEsc: true, ...options }
    };

    // SCROLL LOCK: Position speichern und Body fixieren
    if (this.stack.length === 0) {
        this.scrollPosition = window.scrollY;
        document.body.style.position = 'fixed';
        document.body.style.top = `-${this.scrollPosition}px`;
        document.body.style.width = '100%';
        document.body.classList.add('modal-open');
    }

    // Folge-Modal (es liegt bereits eines darunter): mittig (vertikal + horizontal) auf
    // das darunterliegende Modal setzen, statt auf die Content-Fläche.
    // „Modal davor" = oberstes im Manager-Stack ODER das offene native Service-Modal (showModal).
    // options.anchorToPrevious === false: eigene Position behalten — fuer grosse, eigenstaendige
    // Modale (Archiv-Werk aus dem Dienst-Modal), die sonst in den Rahmen des kleineren
    // Vorgaengers gezwaengt und um den Sidebar-Einzug verschoben wuerden.
    const prev = options.anchorToPrevious === false ? null : this.stack.length > 0
      ? this.stack[this.stack.length - 1].element
      : document.querySelector('.dynamic-layout-dialog.modal-active, dialog[open]');
    if (prev && prev !== element) {
      config.anchorEl = prev;               // bei Fenster-/Bildschirmaenderung neu ausrichten (siehe resize)
      this.anchorTo(element, prev);
    }

    config.seq = ++openSeq;   // Reihenfolge gegenüber Overlays aus bindEscapeClose()
    this.stack.push(config);

    const zIndex = this.baseZIndex + (this.stack.length * this.zIndexStep);
    
    this.backdrop.style.display = 'block';
    this.backdrop.style.pointerEvents = '';
    requestAnimationFrame(() => {
        this.backdrop.style.opacity = '1';
        this.applyBackdrop();
    });

    element.style.zIndex = zIndex;
    element.classList.add('modal-active'); 
    
    // Focus logic: standardmäßig NICHTS fokussieren (Modal einfach öffnen, kein blinkender
    // Cursor im ersten Feld). Nur ein explizit mit [autofocus] markiertes Element wird fokussiert.
    const input = element.querySelector('[autofocus]');
    if (input) setTimeout(() => input.focus(), 50);

    // Nach Layout/Content-Render sicherstellen, dass die Oberkante sichtbar bleibt.
    requestAnimationFrame(() => this.clampIntoView(element));
    setTimeout(() => this.clampIntoView(element), 80);

    return element;
  }

  /**
   * Folge-Modal auf das darunterliegende ausrichten (Mitte bzw. dessen Bounds). Laeuft beim Oeffnen
   * UND bei jeder Fenster-/Bildschirmaenderung — die Werte sind Pixel und veralten sonst, sobald das
   * Browserfenster nach dem Oeffnen groesser/kleiner gezogen wird.
   */
  anchorTo(element, prev) {
    if (!element?.matches || !prev?.isConnected) return;
    // Rückfragen (confirmDialog.js) sind selbst ein Vollbild-Overlay, das seine Box zentriert. Als
    // „Box-Modal" auf die Mitte des Vorgängers geschoben, wanderte die dunkle Fläche mit und die
    // Frage hing schief über dem Score-Fenster (24.10.2026).
    if (element.matches('.confirm-dialog-backdrop')) return;
    const r = prev.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) {
      const set = (k, v) => element.style.setProperty(k, v, 'important');
      if (element.matches('.mm-modal, dialog:not(.dynamic-layout-dialog)')) {
        // Box-Modal → auf den Mittelpunkt des vorherigen Modals
        set('position', 'fixed');
        set('top', (r.top + r.height / 2) + 'px');
        set('left', (r.left + r.width / 2) + 'px');
        set('transform', 'translate(-50%, -50%)');
      } else {
        // Overlay (flex-Zentrier-Container) → Bounds auf das vorherige Modal begrenzen,
        // damit die zentrierte Box darauf landet — ABER innerhalb des Viewports halten,
        // sonst ragt eine große Box (z.B. PDF-Vorschau 90vh) unten/oben raus.
        const M = 10, vh = window.innerHeight;
        const top = Math.max(M, r.top);
        const height = Math.min(r.height, vh - top - M);
        set('position', 'fixed');
        set('top', top + 'px');
        set('left', r.left + 'px');
        set('width', r.width + 'px');
        set('height', height + 'px');
        set('right', 'auto');
        set('bottom', 'auto');
        set('transform', 'none');
      }
      element.dataset.mmStacked = '1';
    }
  }

  closeTop() {
    if (this.stack.length === 0) return;
    const top = this.stack[this.stack.length - 1];
    if (top.options.closeOnEsc) this.close(top.element);
  }

  /**
   * Ton und Höhe des gemeinsamen Backdrops aus dem Stapel bestimmen.
   *
   * `transparentBackdrop` heißt „DIESE Ebene dunkelt nicht zusätzlich ab" — nicht
   * „es wird gar nicht mehr abgedunkelt". Vorher richtete sich der Backdrop immer
   * nach der obersten Ebene: ging ein transparentes Folge-Modal auf (Scores,
   * Documents über dem Archiv-Detail), verschwand die Abdunklung komplett und die
   * Seite sprang hell. Deshalb zählt hier die oberste Ebene, die abdunkeln WILL —
   * der Backdrop bleibt auf deren Höhe liegen und überzieht das Modal darunter
   * damit auch nicht grau.
   */
  applyBackdrop() {
    let dimIndex = -1;
    for (let i = this.stack.length - 1; i >= 0; i--) {
      if (!this.stack[i].options.transparentBackdrop) { dimIndex = i; break; }
    }
    if (dimIndex === -1) {
      this.backdrop.style.background = 'transparent';
      return;
    }
    this.backdrop.style.background = 'rgba(0,0,0,0.6)';
    this.backdrop.style.zIndex = this.baseZIndex + ((dimIndex + 1) * this.zIndexStep) - 1;
  }

  /** Öffnungs-Nummer des obersten Manager-Modals (0 = keins offen). */
  get topSeq() {
    const top = this.stack[this.stack.length - 1];
    return top ? (top.seq || 0) : 0;
  }

  close(modal) {
    const element = typeof modal === 'string' ? document.getElementById(modal) : modal;
    const index = this.stack.findIndex(m => m.element === element);
    if (index === -1) return;

    const config = this.stack[index];
    this.stack.splice(index, 1);

    element.classList.remove('modal-active');
    element.style.zIndex = '';

    // Inline-Stacking-Position (Folge-Modal) zurücksetzen → beim nächsten Öffnen wieder normale Zentrierung
    if (element.dataset.mmStacked) {
      ['position', 'top', 'left', 'right', 'bottom', 'width', 'height', 'transform']
        .forEach(p => element.style.removeProperty(p));
      delete element.dataset.mmStacked;
    }
    // Clamp-Korrektur zurücksetzen
    if ('mmTopBeforeClamp' in element.dataset) {
      element.style.removeProperty('top');
      element.style.removeProperty('max-height');
      element.style.removeProperty('overflow-y');
      delete element.dataset.mmTopBeforeClamp;
    }

    if (this.stack.length === 0) {
        this.backdrop.style.opacity = '0';
        // Während des Ausblendens keine Klicks schlucken — sonst öffnet ein schneller Klick
        // auf den nächsten Eintrag nichts (Backdrop liegt noch 200 ms unsichtbar darüber)
        this.backdrop.style.pointerEvents = 'none';
        setTimeout(() => {
            if (this.stack.length === 0) this.backdrop.style.display = 'none';
        }, 200);
        
        // SCROLL UNLOCK: Body wieder freigeben und zur Position springen
        document.body.classList.remove('modal-open');
        document.body.style.position = '';
        document.body.style.top = '';
        document.body.style.width = '';
        window.scrollTo(0, this.scrollPosition);
    } else {
        this.applyBackdrop();
    }
    
    if (config.options.onClose) config.options.onClose(element);

    // Schließen signalisieren — Module hängen Cleanup an dieses Event (z. B. ✨-Tunes-Panel,
    // Feld-Listener). Wird sowohl beim X-Button als auch via ESC/closeAll ausgelöst.
    element.dispatchEvent(new CustomEvent('modal-closed', { bubbles: false }));
  }
  
  /** Schließt alle Modale. Wirft das onClose eines Modals, ist es trotzdem zu, und die übrigen folgen. */
  closeAll() {
      while(this.stack.length > 0) {
          try { this.close(this.stack[0].element); }
          catch (e) { console.error('[modal-manager] onClose failed', e); }
      }
  }
  
  // Getter/Helper bleiben gleich...
  isOpen(id) { return this.stack.some(item => item.element.id === id); }
  get count() { return this.stack.length; }
}

export const modalManager = new ModalManager();
window.modalManager = modalManager;

// ============================================================
// ESC für Overlays, die NICHT über den modal-manager laufen (eigene Vollbild-
// Overlays, die sich per hidden/remove() schließen). Ein Capture-Listener am
// document schließt das zuletzt geöffnete Overlay und stoppt das Event, damit
// ein darunter liegendes Manager-Modal nicht mitgeschlossen wird. Liegt ein
// Manager-Modal ÜBER dem Overlay (später geöffnet), bleibt ESC beim Manager.
// Einträge räumen sich selbst auf, sobald das Element weg oder versteckt ist;
// die Rückgabe meldet das Overlay sofort ab (beim Schließen per Button aufrufen).
//
//   import { bindEscapeClose } from '/src/components/modal-manager.js';
//   const offEsc = bindEscapeClose(overlayEl, close);
// ============================================================
const escStack = [];

function isGone(el) {
  return !el.isConnected || el.hidden || getComputedStyle(el).display === 'none';
}

export function bindEscapeClose(element, close) {
  if (!element || typeof close !== 'function') return () => {};
  const entry = { element, close, seq: ++openSeq };
  escStack.push(entry);
  const off = () => {
    const i = escStack.indexOf(entry);
    if (i > -1) escStack.splice(i, 1);
  };
  entry.off = off;
  return off;
}

/** true, solange irgendein Modal/Overlay offen ist (Manager-Stapel, Service-Modal, bindEscapeClose-Overlays). */
export function isAnyModalOpen() {
  if (modalManager.count > 0) return true;
  if (document.querySelector('.dynamic-layout-dialog.modal-active')) return true;
  return escStack.some(entry => !isGone(entry.element));
}

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || escStack.length === 0) return;
  for (let i = escStack.length - 1; i >= 0; i--) {
    if (isGone(escStack[i].element)) escStack.splice(i, 1);
  }
  const top = escStack[escStack.length - 1];
  if (!top) return;
  if (modalManager.topSeq > top.seq) return;   // Manager-Modal liegt darüber → dessen ESC
  e.preventDefault();
  e.stopPropagation();
  top.off();
  top.close();
}, true);

// ============================================================
// Native <dialog> global über den modal-manager leiten (EINHEITLICH).
// Statt nativem showModal (Top-Layer, eigener ::backdrop) → modal-manager:
// gemeinsamer Backdrop, ESC, Scroll-Lock, Stacking, Zentrierung auf Content-Fläche.
// Das `open`-Attribut wird trotzdem gesetzt, damit `dialog.open`-Guards + `close`/`cancel`-
// Events der bestehenden Dialoge weiter funktionieren. Service-Modal (dynamic-layout-dialog)
// ist ausgenommen (managt sich selbst per .modal-active).
// ============================================================
if (typeof HTMLDialogElement !== 'undefined' && !HTMLDialogElement.prototype.__mmPatched) {
  HTMLDialogElement.prototype.__mmPatched = true;

  HTMLDialogElement.prototype.showModal = function () {
    if (this.classList.contains('dynamic-layout-dialog')) { this.classList.add('modal-active'); return; }
    this.setAttribute('open', '');   // dialog.open === true → .open-Guards der Dialoge bleiben gültig
    modalManager.open(this, {
      closeOnBackdrop: true,
      closeOnEsc: true,
      onClose: () => {
        this.removeAttribute('open');
        // Native Semantik nachbilden: ESC/Backdrop → 'cancel'+'close'; programmatisch → nur 'close'
        if (!this.__mmProgrammatic) { try { this.dispatchEvent(new Event('cancel')); } catch { /* noop */ } }
        this.__mmProgrammatic = false;
        try { this.dispatchEvent(new Event('close')); } catch { /* noop */ }
      }
    });
  };

  HTMLDialogElement.prototype.close = function (val) {
    if (val !== undefined) this.returnValue = val;
    if (this.classList.contains('dynamic-layout-dialog')) { this.classList.remove('modal-active'); return; }
    if (this.classList.contains('modal-active')) {
      this.__mmProgrammatic = true;
      modalManager.close(this);   // → onClose (removeAttribute open + 'close')
    } else {
      this.removeAttribute('open');
      try { this.dispatchEvent(new Event('close')); } catch { /* noop */ }
    }
  };
}

export default modalManager;