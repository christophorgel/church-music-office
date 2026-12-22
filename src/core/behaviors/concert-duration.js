/**
 * src/core/behaviors/concert-duration.js — Konzert-Fenster (layouts/concert.json, 13.11.2026): Gesamtlaufzeit aller
 * gewählten Stücke (Works.Duration, Millisekunden) über der Musikauswahl. Folgt am selben Tag eine Messe mit
 * demselben Chor (bis 3 Stunden nach Konzertbeginn, wie die Leiste „This evening"), steht dabei, wie viel Zeit bis
 * zur Messe bleibt — läuft das Programm darüber, eine Warnung. Stücke ohne Laufzeit werden genannt.
 * „⏱" an jedem Stück: eigene Dauer für dieses Konzert (Hymn Tunes haben im Archiv meist keine), gespeichert als JSON
 * in Dienste.PieceDurations ({"Piece1": 180000}); das Feld steht unsichtbar im Formular und wird mit dem Dienst gespeichert.
 */
import { behaviorRegistry } from '/src/core/behavior-registry.js';
import { dataService } from '/src/core/data-service.js';
import { getChoirIdsForService } from '/src/core/service-choirs.js';

const f = (r) => (r && r.fields) ? { ...r.fields, id: r.id ?? r.fields.id } : (r || {});
const mins = (t) => { const m = /^(\d{1,2}):(\d{2})/.exec(String(t || '')); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
const clock = (ms) => { const s = Math.round(Math.abs(ms) / 1000); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), sec = s % 60;
    return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`; };
const ampm = (t) => { const v = mins(t); if (v == null) return ''; const h = Math.floor(v / 60), m = v % 60; return `${(h + 11) % 12 + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };
const STYLE_ID = 'concert-duration-style';

function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const st = document.createElement('style');
    st.id = STYLE_ID;
    st.textContent = `
        .dynamic-layout-dialog .cd-bar { display: flex; flex-wrap: wrap; gap: 6px 18px; align-items: center; margin: 0 0 12px; padding: 8px 12px;
            border-radius: 8px; background: #f1f5f9; border: 1px solid #e2e8f0; font-size: 13px; color: #334155; }
        .dynamic-layout-dialog .cd-bar b { color: #0f172a; }
        .dynamic-layout-dialog .cd-bar .cd-ok { color: #047857; font-weight: 600; }
        .dynamic-layout-dialog .cd-bar.cd-over { background: #fef2f2; border-color: #fecaca; }
        .dynamic-layout-dialog .cd-bar .cd-warn { color: #b91c1c; font-weight: 700; }
        .dynamic-layout-dialog .cd-bar .cd-miss { color: #a16207; font-size: 12px; }
        .dynamic-layout-dialog .form-field[data-field="PieceDurations"] { display: none !important; }
        .dynamic-layout-dialog .cd-row { display: flex; align-items: center; }
        .dynamic-layout-dialog .cd-row > .field-label { margin-bottom: 0; }
        .dynamic-layout-dialog .cd-row { margin-bottom: 6px; }
        .dynamic-layout-dialog .cd-chip { margin-left: 8px; padding: 0 8px; border: 1px solid #cbd5e1; background: #f8fafc; color: #475569;
            border-radius: 999px; font: inherit; font-size: 11px; font-weight: 600; cursor: pointer; line-height: 18px; }
        .dynamic-layout-dialog .cd-chip.own { background: #eef2ff; border-color: #c7d2fe; color: #3730a3; }
        .dynamic-layout-dialog .cd-chip.none { border-style: dashed; color: #a16207; }
        .dynamic-layout-dialog .cd-chip-input { margin-left: 8px; width: 64px; font: inherit; font-size: 12px; padding: 0 6px; border: 1px solid #6366f1; border-radius: 6px; }
    `;
    document.head.appendChild(st);
}

/** Die Messe nach dem Konzert (selber Tag, 0–180 min später, gemeinsamer Chor) oder null. */
function followingMass(rec) {
    const day = String(rec.Datum || '').slice(0, 10), start = mins(rec.Uhrzeit);
    if (!day || start == null) return null;
    const mine = getChoirIdsForService(rec.id);
    return (dataService.get('Dienste') || []).map(f)
        .filter(d => String(d.Datum || '').slice(0, 10) === day && Number(d.Auswahl) >= 1 && Number(d.Auswahl) <= 4)
        .filter(d => { const m = mins(d.Uhrzeit); return m != null && m - start >= 0 && m - start <= 180; })
        .filter(d => getChoirIdsForService(d.id).some(c => mine.includes(c)))
        .sort((a, b) => mins(a.Uhrzeit) - mins(b.Uhrzeit))[0] || null;
}

behaviorRegistry['concert-duration'] = {
    label: 'Concert running time',
    description: 'Total running time of the selected pieces; with a Mass right after the concert, the time left before it and a warning when the program runs over.',
    params: {},
    init(ctx) {
        const dlg = ctx.dlg;
        const grid = dlg.querySelector('.music-section .music-grid');
        if (!grid) return;
        ensureStyle();
        dlg.querySelector('.cd-bar')?.remove();
        const bar = document.createElement('div');
        bar.className = 'cd-bar';
        grid.parentElement.insertBefore(bar, grid);
        const rec = f(ctx.record);
        const mass = followingMass(rec);
        const selects = () => [...dlg.querySelectorAll('.music-field-row[data-field-type="music-select"] select')];
        const works = () => dataService.get('Works') || [];

        // Eigene Dauer je Stück (Dienste.PieceDurations)
        const store = dlg.querySelector('.form-field[data-field="PieceDurations"] textarea');
        const own = () => { try { return JSON.parse(store?.value || '{}') || {}; } catch { return {}; } };
        const setOwn = (key, ms) => {
            if (!store) return;
            const o = own();
            if (ms > 0) o[key] = ms; else delete o[key];
            store.value = Object.keys(o).length ? JSON.stringify(o) : '';
            store.dispatchEvent(new Event('input', { bubbles: true }));
            store.dispatchEvent(new Event('change', { bubbles: true }));
            // Das versteckte Textfeld speichert sonst nur beim Verlassen (blur) — das passiert hier nie (15.12.2026: Zeiten gingen verloren)
            ctx.saveFn?.(true);
        };
        const parseClock = (t) => { const m = /^\s*(?:(\d+):)?(\d{1,3})(?::(\d{1,2}))?\s*$/.exec(String(t || ''));
            if (!m) return null; return m[3] != null ? ((Number(m[1] || 0) * 60 + Number(m[2])) * 60 + Number(m[3])) * 1000
                : m[1] != null ? (Number(m[1]) * 60 + Number(m[2])) * 1000 : Number(m[2]) * 60000; };
        const archiveMs = (id) => { const w = f(works().find(x => String(f(x).id ?? f(x).WorksID) === String(id))); const ms = Number(w.Duration); return ms >= 1000 ? ms : 0; };
        const fieldKey = (sel) => sel.closest('.music-field-row')?.dataset.field;

        const chips = () => {
            for (const sel of selects()) {
                const row = sel.closest('.music-field-row');
                const key = fieldKey(sel);
                const label = row?.querySelector('.field-label');
                if (!label || !key) continue;
                let lr = label.parentElement;
                if (!lr.classList.contains('cd-row')) { lr = document.createElement('div'); lr.className = 'cd-row'; label.replaceWith(lr); lr.appendChild(label); }
                // Entfernen löst beim offenen Eingabefeld blur aus, das wieder neu zeichnet — darum nur, was noch drin hängt
                lr.querySelectorAll('.cd-chip, .cd-chip-input').forEach(x => { try { if (x.isConnected) x.remove(); } catch { /* schon weg */ } });
                const id = Number(sel.value);
                if (!(id > 0)) continue;
                const mine = Number(own()[key]) || 0, arch = archiveMs(id);
                const b = document.createElement('button');
                b.type = 'button';
                b.className = 'cd-chip' + (mine ? ' own' : arch ? '' : ' none');
                b.textContent = mine ? `⏱ ${clock(mine)}` : arch ? `⏱ ${clock(arch)}` : '⏱ add time';
                b.title = mine ? 'Duration for this concert (click to change; empty = archive value)' : arch ? 'Duration from the archive — click to set one for this concert' : 'No duration in the archive — click to enter one (e.g. 3:30)';
                if (ctx.isViewOnly) { b.disabled = true; lr.appendChild(b); continue; }
                b.addEventListener('click', (e) => {
                    e.preventDefault();
                    const inp = document.createElement('input');
                    inp.className = 'cd-chip-input';
                    inp.placeholder = 'm:ss';
                    inp.value = mine ? clock(mine) : '';
                    b.replaceWith(inp);
                    inp.focus();
                    let done = false;
                    const finish = (save) => {
                        if (done) return; done = true;
                        if (save) { const v = inp.value.trim(); setOwn(key, v === '' ? 0 : (parseClock(v) || 0)); }
                        update();
                    };
                    inp.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); finish(true); } if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); finish(false); } });
                    inp.addEventListener('blur', () => finish(true));
                });
                lr.appendChild(b);
            }
        };

        const update = () => {
            let total = 0, count = 0;
            const missing = [];
            const o = own();
            for (const sel of selects()) {
                const id = Number(sel.value);
                if (!(id > 0)) continue;
                count++;
                const ms = Number(o[fieldKey(sel)]) || archiveMs(id);
                const w = f(works().find(x => String(f(x).id ?? f(x).WorksID) === String(id)));
                if (ms >= 1000) total += ms; else missing.push(String(w.Title || `#${id}`).slice(0, 40));
            }
            const parts = [`<span>Total running time: <b>${clock(total)}</b>${count ? ` · ${count} piece${count > 1 ? 's' : ''}` : ''}</span>`];
            let over = false;
            if (mass) {
                const avail = (mins(mass.Uhrzeit) - mins(rec.Uhrzeit)) * 60000;
                const left = avail - total;
                over = left < 0;
                parts.push(over
                    ? `<span class="cd-warn">⚠ ${clock(left)} longer than the time until Mass at ${ampm(mass.Uhrzeit)}</span>`
                    : `<span>Until Mass at ${ampm(mass.Uhrzeit)}: <span class="cd-ok">${clock(left)} left</span> of ${clock(avail)}</span>`);
            }
            if (missing.length) parts.push(`<span class="cd-miss" title="${missing.join(' · ').replace(/"/g, '&quot;')}">Without duration: ${missing.length} piece${missing.length > 1 ? 's' : ''} (not counted) — use ⏱ at the piece</span>`);
            bar.classList.toggle('cd-over', over);
            bar.innerHTML = parts.join('');
            chips();
        };
        if (!dlg._cdHooked) {
            dlg._cdHooked = true;
            dlg.addEventListener('change', (e) => { if (e.target.closest?.('.music-field-row')) dlg._cdUpdate?.(); });
        }
        dlg._cdUpdate = () => { if (dlg.contains(bar)) update(); };
        update();
    },
};
