/**
 * src/core/behaviors/move-pieces-up.js — „⬆ Move pieces up" im Proben-Fenster (28.11.2026).
 *
 * Knopf in der Titelzeile von „Music Selection": schiebt die Stücke Piece 2–9 (ChoirPiece1–8) lückenlos
 * nach oben, wenn eines dazwischen gelöscht wurde. Piece 1 (Service music) und der Abschnitt
 * „Section Leader Rehearsal" (SLPiece1–3) bleiben unberührt; die Zeiten bleiben an ihrer Position
 * (der Ablauf bleibt gleich, die Stücke rücken in die freien Plätze). Speichert einmal, eine Meldung.
 */
import { behaviorRegistry } from '/src/core/behavior-registry.js';
import { notify } from '/src/core/notifications.js';
import { logger } from '/src/core/logger.js';

const SLOT_IDS = ['Piece1', 'Piece2', 'Piece3', 'Piece4', 'Piece5', 'Piece6', 'Piece7', 'Piece8'];

behaviorRegistry['move-pieces-up'] = {
    label: 'Move pieces up',
    description: 'Button in Music Selection: closes gaps between Piece 2 and Piece 9 (Section Leader pieces excluded).',
    hasButton: false,
    params: {},
    init(ctx) {
        const { dlg, prefix } = ctx;
        const title = dlg.querySelector('.music-section[data-section-id="sec_music"] .section-title');
        if (!title || title.querySelector('.move-pieces-up-btn')) return;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn ghost move-pieces-up-btn';
        btn.textContent = '⬆ Move pieces up';
        btn.title = 'Close gaps: Piece 2–9 move up into empty slots (times stay; Section Leader pieces are not touched)';
        title.classList.add('has-action');
        title.appendChild(btn);
        if (ctx.isViewOnly) { btn.disabled = true; return; }

        btn.addEventListener('click', async (e) => {
            e.preventDefault(); e.stopPropagation();
            const sels = SLOT_IDS.map(id => document.getElementById(`${prefix}Details${id}`));
            if (sels.some(s => !s)) return;
            const before = sels.map(s => ({ value: s.value, label: s.selectedOptions[0]?.textContent || '' }));
            const filled = before.filter(v => v.value);
            const after = SLOT_IDS.map((_, i) => filled[i] || { value: '', label: '' });
            if (after.every((v, i) => v.value === before[i].value)) { notify.info('No gaps — nothing to move.'); return; }
            sels.forEach((sel, i) => {
                const v = after[i].value;
                if (v && ![...sel.options].some(o => o.value === v)) sel.add(new Option(after[i].label || `Work ${v}`, v));
                sel.value = v;
                ctx.searchableInstances?.[SLOT_IDS[i]]?.refresh?.();
            });
            try {
                await ctx.saveFn(true);
                notify.success('Pieces moved up and saved.');
            } catch (err) {
                logger.error('move-pieces-up save failed', err);
                notify.error('Could not save — please try again.');
            }
        });
    },
};
