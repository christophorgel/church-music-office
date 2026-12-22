/**
 * /src/core/rehearsal-targets.js
 * Probenplaner: Für WELCHEN Chor wird ein Stück geprobt?
 *
 * Singen mehrere Chöre im Dienst (Church Choir + Section Leaders, dazu z. B. Schola), gibt es
 * getrennte Proben — Section-Leader-Probe, Chorprobe, Schola-Probe. Dann wird gefragt, statt
 * das Stück automatisch in eine davon zu legen. Genutzt vom Service-Dialog
 * (ModalLayoutRenderer).
 */
import { modalManager } from '/src/components/modal-manager.js';
import { escapeHtml } from '/src/core/utils.js';
import { logger } from '/src/core/logger.js';

function injectStyles() {
    if (document.getElementById('rehearsal-targets-css')) return;
    const style = document.createElement('style');
    style.id = 'rehearsal-targets-css';
    // Grundoptik (.anthem-reh-prompt / .arp-*) kommt aus ModalLayoutRenderer.css
    style.textContent = `
        .anthem-reh-prompt .arp-choices { display: flex; flex-direction: column; gap: 8px; margin-bottom: 14px; }
        .anthem-reh-prompt .arp-choice {
            padding: 10px 14px; border: 1px solid var(--color-border, rgba(0,0,0,.08)); border-radius: 8px;
            background: var(--color-bg-elevated, #fff); color: var(--color-text, #1e293b);
            font-size: 14px; font-weight: 600; text-align: left; cursor: pointer;
        }
        .anthem-reh-prompt .arp-choice:hover { border-color: var(--brand-gold); background: rgb(var(--brand-rgb) / .08); }
        .anthem-reh-prompt .arp-choice.is-all { font-weight: 500; color: var(--color-text-secondary, #475569); }
    `;
    document.head.appendChild(style);
}

/**
 * Ermittelt die Ziel-Chöre für den Probenplaner.
 * @param {number|string} diensteId
 * @param {string} label  Stücktitel(-liste) für den Dialogtext
 * @returns {Promise<number[]|undefined|null>}
 *   number[]  — gewählte/einzige Chöre → als choir_ids an rehearsal-autofill.php
 *   undefined — kein probender Chor zugeordnet → Server entscheidet wie bisher
 *   null      — abgebrochen → keine Proben eintragen
 */
export async function pickRehearsalChoirs(diensteId, label) {
    let choirs = [];
    try {
        const r = await fetch('/api/rehearsal-autofill.php', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
            body: JSON.stringify({ action: 'targets', dienst_id: parseInt(diensteId) })
        });
        const d = await r.json().catch(() => ({}));
        if (r.ok && Array.isArray(d.choirs)) choirs = d.choirs;
    } catch (e) {
        logger.warn('[RehearsalTargets] targets failed', e);
    }
    if (choirs.length === 0) return undefined;
    if (choirs.length === 1) return [choirs[0].id];
    return promptChoirChoice(choirs, label);
}

function promptChoirChoice(choirs, label) {
    injectStyles();
    return new Promise((resolve) => {
        const wrap = document.createElement('div');
        wrap.className = 'mm-modal anthem-reh-prompt';
        wrap.innerHTML = `
            <div class="arp-title">Which rehearsals?</div>
            <div class="arp-sub">Several choirs sing this service. Which choir should rehearse ${label ? `"${escapeHtml(label)}"` : 'this piece'}?</div>
            <div class="arp-choices">
                ${choirs.map(c => `<button type="button" class="arp-choice" data-choir="${c.id}">${escapeHtml(c.name)}</button>`).join('')}
                <button type="button" class="arp-choice is-all" data-choir="all">All of them</button>
            </div>
            <div class="arp-actions">
                <button type="button" class="arp-cancel">Don't schedule</button>
            </div>`;
        document.body.appendChild(wrap);

        let settled = false;
        const done = (val) => { if (settled) return; settled = true; modalManager.close(wrap); wrap.remove(); resolve(val); };

        wrap.querySelectorAll('.arp-choice').forEach(btn => btn.addEventListener('click', () => {
            done(btn.dataset.choir === 'all' ? choirs.map(c => c.id) : [parseInt(btn.dataset.choir)]);
        }));
        wrap.querySelector('.arp-cancel').addEventListener('click', () => done(null));

        modalManager.open(wrap, { closeOnBackdrop: true, closeOnEsc: true, onClose: () => done(null) });
        requestAnimationFrame(() => wrap.querySelector('.arp-choice')?.focus());
    });
}
