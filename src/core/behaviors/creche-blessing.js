/**
 * src/core/behaviors/creche-blessing.js — Heiligabend (13.11.2026): in allen Messen am 24.12. (Titel „… Vigil Mass",
 * „… Mass during the Night") gehört die „Blessing of the Crèche" in die Opening Hymn: Strophen 1–3, dann die Segnung,
 * dann die letzte Strophe. Keine eigene Musik, kein Text — nur der Hinweis im Fenster; das Übersichtsblatt
 * (modale/ServiceTitlePdf.js) teilt die Opening Hymn entsprechend in drei Zeilen.
 */
import { behaviorRegistry } from '/src/core/behavior-registry.js';

export const CRECHE_FEAST = /vigil mass|during the night|midnight/i;

behaviorRegistry['creche-blessing'] = {
    label: 'Blessing of the Crèche',
    description: 'Christmas Eve Masses: the Opening Hymn is split — verses 1–3, Blessing of the Crèche, last verse.',
    params: {},
    init(ctx) {
        const dlg = ctx.dlg;
        dlg.querySelector('.cb-row')?.remove();
        const feast = String(ctx.getField(ctx.record, 'Feast') || '');
        const day = String(ctx.getField(ctx.record, 'Datum') || '').slice(5, 10);
        if (day !== '12-24' || !CRECHE_FEAST.test(feast)) return;
        const after = dlg.querySelector('.music-field-row[data-field="HymnOpen"]');
        if (!after) return;
        const row = document.createElement('div');
        row.className = 'cb-row';
        row.style.cssText = 'grid-column: 1 / -1; padding: 6px 12px; margin: 2px 0 6px; border-radius: 8px; background: #f8fafc; border: 1px dashed #cbd5e1; font-size: 12.5px; color: #475569;';
        row.innerHTML = '<b style="color:#334155">Blessing of the Crèche</b> during the Opening Hymn: verses 1–3 → Blessing of the Crèche → last verse';
        after.insertAdjacentElement('afterend', row);
    },
};
