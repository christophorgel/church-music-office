/**
 * src/core/behaviors/rehearsal-service-music.js — „Service music“ im Proben-Fenster (04.10.2026).
 * Sitzt als „Piece 1“ in Music Selection (Feld ServiceMusicSlot, Zeit ServiceMusicVon/Bis); darüber die
 * Warm-up-Zeile: immer die ersten 10 Minuten ab Probenbeginn (nur Anzeige, wird nicht gespeichert).
 * Zeigt die Mappe (ServiceScores) eines Dienstes, die zur Probe gehört — automatisch die Choir-Mappe
 * des nächsten Sonntags, an dem der Chor singt; änderbar (Dienst + Mappe), sofort gespeichert.
 * Dieselbe Mappe nehmen „Download All“ (service-emails.js) und die iPad-App (app-scores-lib.php) mit.
 * Daten: api/rehearsal-service-music.php. Self-registering.
 */
import { behaviorRegistry } from '/src/core/behavior-registry.js';
import { authService } from '/src/core/auth-service.js';
import { notify } from '/src/core/notifications.js';
import { escapeHtml as esc } from '/src/core/utils.js';

const API = '/api/rehearsal-service-music.php';
const BTN = 'flex:0 0 40px;height:34px;display:inline-flex;align-items:center;justify-content:center;border:1px solid var(--hairline,#e2e8f0);border-radius:8px;text-decoration:none;font-size:16px;background:var(--card-bg,#fff)';

export async function loadRehearsalServiceMusic(dienstId) {
    const res = await fetch(`${API}?dienst=${encodeURIComponent(dienstId)}`, { credentials: 'same-origin' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
}
export const scoreUrl = (scoreId) => `/api/occasion-files.php?action=score&id=${encodeURIComponent(scoreId)}`;

/** Warm-up-Zeile: Probenbeginn bis +10 Minuten, folgt der Startzeit */
function setupWarmUp(ctx) {
    const label = ctx.dlg.querySelector('.form-field[data-field="WarmUp"] input');
    const time = ctx.dlg.querySelector('.form-field[data-field="WarmUpTime"] input');
    if (!time) return;
    if (label) label.value = 'Warm-up (10 min)';
    const start = ctx.dlg.querySelector('.form-field[data-field="Uhrzeit"] input');
    const fmt = (min) => { const h = Math.floor(min / 60) % 24, m = min % 60; return `${(h % 12) || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };
    // Wie die Zeitpaare der Pieces: zwei Felder, nur ausgegraut (nicht änderbar)
    const field = time.closest('.form-field');
    field.classList.add('time-pair-field');
    time.outerHTML = `<div class="time-pair-inputs"><input type="text" class="form-control time-input" data-wu="von" disabled>
        <span class="time-separator">&ndash;</span><input type="text" class="form-control time-input" data-wu="bis" disabled></div>`;
    const von = field.querySelector('[data-wu="von"]'), bis = field.querySelector('[data-wu="bis"]');
    const update = () => {
        const v = start?._usCtrl?.getValue?.() || String(ctx.record?.Uhrzeit ?? ctx.record?.fields?.Uhrzeit ?? '');
        const [h, m] = v.split(':').map(Number);
        const ok = Number.isFinite(h);
        von.value = ok ? fmt(h * 60 + (m || 0)) : '';
        bis.value = ok ? fmt(h * 60 + (m || 0) + 10) : '';
    };
    update();
    start?.addEventListener('change', update);
    start?.addEventListener('blur', update);
}

behaviorRegistry['rehearsal-service-music'] = {
    label: 'Service music (rehearsal)',
    description: 'Folder of a service shown with the rehearsal (default: Choir folder of the next Sunday the choir sings); also in Download All and the iPad app.',
    params: {},
    async init(ctx) {
        const dienstId = ctx.record?.id ?? ctx.service?.id;
        if (!dienstId) return;
        setupWarmUp(ctx);
        const slot = ctx.dlg.querySelector('.form-field[data-field="ServiceMusicSlot"]');
        if (!slot) return;
        slot.classList.add('rsm-block');
        slot.querySelector('input')?.remove();
        slot.querySelector('.rsm-body')?.remove();
        const body = document.createElement('div');
        body.className = 'rsm-body';
        body.style.cssText = 'font-size:13px';
        body.textContent = 'Loading…';
        slot.appendChild(body);

        const render = (d) => {
            const e = d.effective;
            const autoOpt = `<option value="">Automatic — ${d.auto ? esc(d.auto.label) + ' (next Sunday the choir sings)' : 'no choir Sunday found'}</option>`;
            const none = d.chosen.role === 'none';
            const sel = none ? 'none' : (d.chosen.target ? String(d.chosen.target) : '');
            // Immer die Choir-Mappe: zur Auswahl Messen mit Chor oder fertiger Choir-Mappe (plus die gewählte)
            const list = d.services.filter(s => s.choir || s.ready.includes('choir') || String(s.id) === sel);
            const open = e?.scoreId
                ? `<a href="${scoreUrl(e.scoreId)}" target="_blank" rel="noopener" title="Open ${esc(e.label)}" style="${BTN}">📁</a>`
                : `<span title="${e ? esc(e.label) + ' — not generated yet (Generate PDFs in that service)' : 'No service music'}" style="${BTN};opacity:.45;cursor:help">${e ? '⚠' : '–'}</span>`;
            body.innerHTML = `
                <div style="display:flex;gap:6px;align-items:center">
                    <select class="form-control rsm-svc" style="flex:1;min-width:0"${ctx.isViewOnly ? ' disabled' : ''}>${autoOpt}
                        ${list.map(s => `<option value="${s.id}" ${String(s.id) === sel ? 'selected' : ''}>Choir folder · ${esc(s.label)}${s.ready.includes('choir') ? '' : ' (not generated yet)'}</option>`).join('')}
                        <option value="none" ${none ? 'selected' : ''}>— No service music —</option></select>
                    ${open}
                </div>`;
            const save = async () => {
                try {
                    const res = await fetch(API, { method: 'POST', credentials: 'same-origin',
                        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': authService.getCsrfToken?.() || '' },
                        body: JSON.stringify((v => v === 'none' ? { dienst: dienstId, target: null, role: 'none' } : { dienst: dienstId, target: v || null, role: 'choir' })(body.querySelector('.rsm-svc').value)) });
                    if (!res.ok) throw new Error(`HTTP ${res.status}`);
                    render(await res.json());
                } catch (err) { notify.error('Could not save service music: ' + err.message); }
            };
            body.querySelector('.rsm-svc').onchange = save;
        };
        try { render(await loadRehearsalServiceMusic(dienstId)); }
        catch { body.textContent = 'Service music could not be loaded.'; }
    }
};
