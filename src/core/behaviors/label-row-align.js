/**
 * src/core/behaviors/label-row-align.js — Felder einer Rasterzeile bleiben bündig (15.12.2026).
 * Regel (Christoph): Bricht in einer Zeile des Musik-Rasters ein Feldkopf um (langer Titel, Abzeichen wie „🎼 Christmas 2026“),
 * bekommen alle Feldköpfe dieser Zeile dieselbe Höhe — die Eingabefelder darunter stehen dann wieder auf einer Linie,
 * links wie rechts, bei 2 oder 3 Spalten. Läuft bei jeder Änderung im Fenster (Abzeichen kommen nachträglich) und beim
 * Größenwechsel. Self-registering; der Renderer hängt das Behavior an jedes Dienst- und Werk-Layout (wie last-changed).
 */
import { behaviorRegistry } from '/src/core/behavior-registry.js';

const STYLE_ID = 'label-row-align-style';
function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const st = document.createElement('style');
    st.id = STYLE_ID;
    // Feldkopf mit Ausgleichshöhe: Inhalt unten, direkt über dem Eingabefeld
    st.textContent = `.dynamic-layout-dialog .lra-pad { display: flex; flex-wrap: wrap; align-content: flex-end; align-items: center; }`;
    document.head.appendChild(st);
}

/** Feldköpfe je Rasterzeile auf gleiche Höhe bringen. */
export function alignLabelRows(root) {
    for (const grid of root.querySelectorAll('.music-grid')) {
        const items = [...grid.children].filter(c => c.classList.contains('music-field-row') && c.firstElementChild);
        const heads = items.map(i => i.firstElementChild);
        heads.forEach(h => { h.style.minHeight = ''; h.classList.remove('lra-pad'); });
        const rows = new Map();
        items.forEach((it, k) => {
            if (!it.offsetParent) return;                       // ausgeblendet
            const top = it.offsetTop;
            if (!rows.has(top)) rows.set(top, []);
            rows.get(top).push(heads[k]);
        });
        for (const hs of rows.values()) {
            if (hs.length < 2) continue;
            const hgt = hs.map(h => h.offsetHeight);
            const max = Math.max(...hgt);
            hs.forEach((h, i) => { if (hgt[i] < max) { h.style.minHeight = max + 'px'; h.classList.add('lra-pad'); } });
        }
    }
}

behaviorRegistry['label-row-align'] = {
    label: 'Align field rows',
    description: 'When a field heading wraps (long title or badge), the other headings in that row get the same height so the inputs stay in line.',
    params: {},
    init(ctx) {
        const dlg = ctx.dlg;
        if (!dlg || dlg._lraHooked) return;
        dlg._lraHooked = true;
        ensureStyle();
        let pending = false;
        const schedule = () => {
            if (pending) return;
            pending = true;
            requestAnimationFrame(() => { pending = false; if (dlg.isConnected) alignLabelRows(dlg); });
        };
        new MutationObserver(schedule).observe(dlg, { childList: true, subtree: true, characterData: true });
        const ro = new ResizeObserver(schedule);
        ro.observe(dlg);
        schedule();
    },
};
