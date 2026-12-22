/**
 * /src/core/module-loader.js
 * Zentraler Service für Modul-Ladeübergänge
 * 
 * Zeigt ein weißes Overlay während Module geladen werden,
 * damit der User nicht sieht wie sich das UI aufbaut.
 */

class ModuleLoader {
    constructor() {
        this.overlay = null;
        this.isVisible = false;
        this.minDisplayTime = 200; // Mindestanzeigezeit in ms (verhindert Flackern)
        this.showTimestamp = 0;
    }

    /**
     * Initialisiert das Overlay-Element (einmalig)
     */
    init() {
        if (this.overlay) return;

        this.overlay = document.createElement('div');
        this.overlay.id = 'module-loading-overlay';
        this.overlay.innerHTML = `
            <div class="module-loader-content">
                <div class="module-loader-spinner"></div>
                <p class="module-loader-text">Loading...</p>
            </div>
        `;

        // Styles direkt inline (oder in main.css)
        this.overlay.style.cssText = `
            position: absolute;
            top: 0;
            left: 0;
            right: 0;
            bottom: 0;
            background: #ffffff;
            z-index: 9999;
            display: flex;
            flex-direction: column;
            align-items: center;
            justify-content: center;
            opacity: 1;
            transition: opacity 0.25s ease-out;
            pointer-events: all;
        `;

        // Spinner Styles
        const style = document.createElement('style');
        style.textContent = `
            #module-loading-overlay.fade-out {
                opacity: 0;
                pointer-events: none;
            }
            
            .module-loader-content {
                display: flex;
                flex-direction: column;
                align-items: center;
                gap: 16px;
            }
            
            .module-loader-spinner {
                width: 36px;
                height: 36px;
                border: 3px solid #e5e7eb;
                border-top-color: var(--brand-gold);
                border-radius: 50%;
                animation: moduleLoaderSpin 0.8s linear infinite;
            }
            
            .module-loader-text {
                margin: 0;
                font-size: 14px;
                color: #6b7280;
                font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
            }
            
            @keyframes moduleLoaderSpin {
                to { transform: rotate(360deg); }
            }
            
            /* Modul-Container startet unsichtbar */
            .module-container {
                opacity: 0;
                transition: opacity 0.2s ease-in;
            }
            
            .module-container.module-ready {
                opacity: 1;
            }
        `;
        document.head.appendChild(style);
    }

    /**
     * Zeigt das Loading-Overlay
     * @param {string} message - Optionaler Ladetext
     */
    show(message = 'Loading...') {
        this.init();

        const container = document.getElementById('tab-content');
        if (!container) return;

        // Overlay zum Container hinzufügen
        this.overlay.classList.remove('fade-out');
        
        const textEl = this.overlay.querySelector('.module-loader-text');
        if (textEl) textEl.textContent = message;

        // Falls noch nicht im DOM
        if (!container.contains(this.overlay)) {
            container.style.position = 'relative';
            container.appendChild(this.overlay);
        }

        this.isVisible = true;
        this.showTimestamp = Date.now();
    }

    /**
     * Versteckt das Loading-Overlay mit sanftem Fade-Out
     * Respektiert minDisplayTime um Flackern zu verhindern
     */
    hide() {
        if (!this.overlay || !this.isVisible) return;

        const elapsed = Date.now() - this.showTimestamp;
        const remaining = Math.max(0, this.minDisplayTime - elapsed);

        setTimeout(() => {
            this.overlay.classList.add('fade-out');
            this.isVisible = false;

            // Nach Transition entfernen
            setTimeout(() => {
                if (this.overlay.parentNode) {
                    this.overlay.parentNode.removeChild(this.overlay);
                }
            }, 300);
        }, remaining);
    }

    /**
     * Markiert das aktuelle Modul als "ready" (für CSS-Transition)
     */
    setModuleReady() {
        const moduleContainer = document.querySelector('#tab-content .module-container');
        if (moduleContainer) {
            moduleContainer.classList.add('module-ready');
        }
        this.hide();
    }

    /**
     * Wrapper für async Funktionen - zeigt automatisch Loading
     * @param {Function} asyncFn - Async Funktion die ausgeführt werden soll
     * @param {string} message - Optionaler Ladetext
     */
    async wrap(asyncFn, message = 'Loading...') {
        this.show(message);
        try {
            await asyncFn();
        } finally {
            this.hide();
        }
    }

    /**
     * Entfernt das "ready" von allen Modulen (vor Tab-Wechsel)
     */
    resetModules() {
        document.querySelectorAll('.module-container.module-ready').forEach(el => {
            el.classList.remove('module-ready');
        });
    }
}

// Singleton Export
export const moduleLoader = new ModuleLoader();
export default moduleLoader;