/**
 * src/core/behaviors/work-scoring.js — „🎼" an jedem Stück mit mehreren Besetzungen (13.12.2026, src/core/work-scorings.js).
 * Im Dienst-Fenster (jede Art: Messe, Konzert, Lessons & Carols …) steht neben dem Stück, welche Fassung dieser Dienst
 * nutzt (z. B. „Original" oder „Christmas"); Klick → schwebendes Auswahlfenster (.ws-pop), gespeichert sofort in ServiceWorkScorings (nicht mit dem
 * Formular). Die Musiker-Mappen und „Add seats for these instruments" im Anwesenheitsfenster richten sich danach.
 * Self-registering; der Renderer hängt das Behavior an jedes Dienst-Layout (wie last-changed).
 */
import { behaviorRegistry } from '/src/core/behavior-registry.js';
import { authService } from '/src/core/auth-service.js';
import { notify } from '/src/core/notifications.js';
import { escapeHtml as esc } from '/src/core/utils.js';
import { loadServiceScorings, setServiceScoring } from '/src/core/work-scorings.js';

const STYLE_ID = 'work-scoring-style';
function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const st = document.createElement('style');
    st.id = STYLE_ID;
    st.textContent = `
        .dynamic-layout-dialog .ws-row { display: flex; align-items: center; flex-wrap: wrap; }
        .dynamic-layout-dialog .ws-row > .field-label { margin-bottom: 0; }
        .dynamic-layout-dialog .ws-chip { margin-left: 8px; padding: 0 8px; border: 1px solid #fcd34d; background: #fffbeb; color: #92400e;
            border-radius: 999px; font: inherit; font-size: 11px; font-weight: 600; cursor: pointer; line-height: 18px; white-space: nowrap; }
        .dynamic-layout-dialog .ws-chip.ws-own { background: #fde68a; border-color: #f59e0b; }
        .dynamic-layout-dialog .ws-chip:disabled { cursor: default; }
        .ws-pop { position: fixed; z-index: 100000; min-width: 220px; max-width: 340px; background: #fff; border: 1px solid #fcd34d;
            border-radius: 10px; box-shadow: 0 12px 32px rgba(0,0,0,.18); padding: 6px; font-size: 13px; }
        .ws-pop .ws-pop-title { font-size: 11px; font-weight: 600; color: #92400e; padding: 4px 8px 6px; text-transform: uppercase; letter-spacing: .03em; }
        .ws-pop button { display: block; width: 100%; text-align: left; border: 1px solid transparent; background: none; border-radius: 8px;
            padding: 6px 8px; cursor: pointer; font: inherit; color: #1e293b; }
        .ws-pop button:hover, .ws-pop button:focus { background: #fffbeb; border-color: #fde68a; outline: none; }
        .ws-pop button.ws-cur { background: #fde68a; border-color: #f59e0b; }
        .ws-pop .ws-pop-name { font-weight: 600; }
        .ws-pop .ws-pop-def { font-weight: 400; color: #92400e; font-size: 11px; }
        .ws-pop .ws-pop-instr { font-size: 11px; color: #64748b; margin-top: 1px; }
    `;
    document.head.appendChild(st);
}

behaviorRegistry['work-scoring'] = {
    label: 'Scoring per piece',
    description: 'For pieces with more than one scoring (e.g. Original and a Christmas version): which one this service uses.',
    params: {},
    async init(ctx) {
        const dlg = ctx.dlg;
        const rec = ctx.record?.fields ? { ...ctx.record.fields, id: ctx.record.id ?? ctx.record.fields.id } : (ctx.record || {});
        const sid = Number(rec.id);
        if (!(sid > 0) || !dlg) return;
        ensureStyle();
        const canEdit = !ctx.isViewOnly && !!authService.isAdmin?.();
        const selects = () => [...dlg.querySelectorAll('.music-field-row[data-field-type="music-select"] select')];
        let works = new Map();

        // Auswahl als schwebendes Fenster am Abzeichen — das Formular darunter verrutscht nicht (Christoph, 13.12.2026)
        const closePopup = () => { document.querySelector('.ws-pop')?._close?.(); };
        const openPopup = (chip, w, eff) => {
            const was = document.querySelector('.ws-pop');
            closePopup();
            if (was && was._chip === chip) return;           // zweiter Klick aufs Abzeichen schließt nur
            const pop = document.createElement('div');
            pop.className = 'ws-pop';
            pop._chip = chip;
            pop.innerHTML = `<div class="ws-pop-title">Scoring at this service</div>` + w.scorings.map(x => `
                <button type="button" data-id="${x.id}" class="${x.id === eff.id ? 'ws-cur' : ''}">
                    <div><span class="ws-pop-name">${x.id === eff.id ? '✓ ' : ''}${esc(x.name)}</span>${x.isDefault ? ' <span class="ws-pop-def">default</span>' : ''}</div>
                    <div class="ws-pop-instr">${esc((x.instruments || []).join(' · ') || 'no instrument parts')}</div>
                </button>`).join('');
            document.body.appendChild(pop);
            const r = chip.getBoundingClientRect();
            const pw = pop.offsetWidth, ph = pop.offsetHeight;
            let left = Math.min(r.left, window.innerWidth - pw - 8), top = r.bottom + 6;
            if (top + ph > window.innerHeight - 8) top = Math.max(8, r.top - ph - 6);
            pop.style.left = Math.max(8, left) + 'px'; pop.style.top = top + 'px';
            const onDoc = (ev) => { if (!pop.contains(ev.target) && ev.target !== chip) close(); };
            const onKey = (ev) => { if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); close(); } };
            const close = () => {
                document.removeEventListener('mousedown', onDoc, true);
                document.removeEventListener('keydown', onKey, true);
                dlg.removeEventListener('scroll', close, true);
                pop.remove();
            };
            pop._close = close;
            setTimeout(() => {
                document.addEventListener('mousedown', onDoc, true);
                document.addEventListener('keydown', onKey, true);
                dlg.addEventListener('scroll', close, true);
            }, 0);
            pop.querySelector('button.ws-cur, button')?.focus();
            pop.addEventListener('click', async (ev) => {
                const btn = ev.target.closest('button[data-id]');
                if (!btn) return;
                const id = Number(btn.dataset.id);
                close();
                if (id === eff.id) return;
                const def = w.scorings.find(x => x.isDefault) || w.scorings[0];
                try {
                    await setServiceScoring(sid, w.worksId, id === def.id ? 0 : id);
                    w.chosen = id === def.id ? 0 : id; w.effective = id;
                    notify.success(`Scoring: ${w.scorings.find(x => x.id === id)?.name || ''}`);
                } catch (err) { notify.error(err.message); }
                chips();
            });
        };

        const chips = () => {
            closePopup();
            dlg.querySelectorAll('.ws-chip').forEach(x => x.remove());
            for (const sel of selects()) {
                const w = works.get(Number(sel.value));
                if (!w || w.scorings.length < 2) continue;
                const row = sel.closest('.music-field-row');
                const label = row?.querySelector('.field-label');
                if (!label) continue;
                let lr = label.parentElement;
                if (!lr.classList.contains('cd-row') && !lr.classList.contains('ws-row')) {
                    lr = document.createElement('div'); lr.className = 'ws-row'; label.replaceWith(lr); lr.appendChild(label);
                }
                const eff = w.scorings.find(s => s.id === w.effective) || w.scorings[0];
                const b = document.createElement('button');
                b.type = 'button';
                b.className = 'ws-chip' + (w.chosen ? ' ws-own' : '');
                b.textContent = `🎼 ${eff.short || eff.name}`;   // Arrangement: nur die Fassung („Christmas 2026“), voller Name im Tooltip
                b.title = `Scoring at this service${w.chosen ? '' : ' (default of the work)'}: ${eff.name}\n${eff.instruments.join(' · ') || 'no instrument parts'}${canEdit ? '\nClick to choose another scoring' : ''}`;
                b.disabled = !canEdit;
                b.addEventListener('click', (e) => {
                    e.preventDefault(); e.stopPropagation();
                    openPopup(b, w, eff);
                });
                lr.appendChild(b);
            }
        };

        const refresh = async () => {
            const ids = [...new Set(selects().map(s => Number(s.value)).filter(v => v > 0))];
            try {
                const d = await loadServiceScorings(sid, ids);
                works = new Map((d.works || []).filter(w => !w.preMusic).map(w => [w.worksId, w]));
            } catch { works = new Map(); }
            if (dlg.isConnected) chips();
        };
        if (!dlg._wsHooked) {
            dlg._wsHooked = true;
            let t = null;
            dlg.addEventListener('change', (e) => {
                if (!e.target.closest?.('.music-field-row')) return;
                clearTimeout(t); t = setTimeout(() => dlg._wsRefresh?.(), 300);
            });
        }
        dlg._wsRefresh = refresh;
        await refresh();
    },
};
