/**
 * src/core/behaviors/concert-more-pieces.js — Konzert-Fenster (15.12.2026): Standardmäßig Stück 1–10
 * (links ungerade, rechts gerade Nummern), Stück 11–20 (Dienste.ChoirPiece11–20) erscheinen paarweise über
 * „＋ 2 more pieces“. Schon belegte Stücke sind beim Öffnen immer sichtbar.
 */
import { behaviorRegistry } from '/src/core/behavior-registry.js';

const BASE = 10, MAX = 20;

behaviorRegistry['concert-more-pieces'] = {
    label: 'Concert: more pieces',
    description: 'Shows pieces 1–10; a button adds two more slots at a time (up to 20).',
    params: {},
    init(ctx) {
        const dlg = ctx.dlg;
        const grid = dlg.querySelector('.music-section .music-grid');
        if (!grid) return;
        const row = (i) => dlg.querySelector(`.music-field-row[data-field="Piece${i}"]`);
        const filled = (i) => Number(row(i)?.querySelector('select')?.value) > 0;
        let shown = BASE;
        for (let i = MAX; i > BASE; i--) if (filled(i)) { shown = i + (i % 2); break; }
        dlg.querySelector('.cmp-more')?.remove();
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'cmp-more';
        btn.textContent = '＋ 2 more pieces';
        btn.style.cssText = 'margin:8px 0 4px;padding:3px 12px;border:1px dashed #94a3b8;background:#f8fafc;color:#334155;border-radius:999px;font:inherit;font-size:12px;font-weight:600;cursor:pointer;';
        const apply = () => {
            for (let i = BASE + 1; i <= MAX; i++) { const r = row(i); if (r) r.style.display = i <= shown ? '' : 'none'; }
            btn.hidden = shown >= MAX || ctx.isViewOnly;
            dlg._cdUpdate?.();   // Laufzeit-Chips für neue Zeilen
        };
        btn.addEventListener('click', (e) => {
            e.preventDefault();
            shown = Math.min(MAX, shown + 2);
            apply();
            row(shown - 1)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        });
        grid.after(btn);
        apply();
    },
};
