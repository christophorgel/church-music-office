/**
 * /src/components/OccasionEditorModal.js
 *
 * Modal zum manuellen Hinzufügen/Entfernen der liturgischen Anlässe
 * ("Liturgical Year — Assigned Sundays") eines Chorstücks.
 *
 * - Lädt den Anlass-Katalog (/api/occasion-suggest.php?action=occasions)
 *   + die aktuell zugeordneten Anlässe (?action=assigned&work_id=).
 * - Klick auf eine Zeile schaltet die Zuordnung um:
 *     an  → POST { action:'apply',    occasions:[{occasion_key, source:'manual'}] }
 *     aus → POST { action:'unassign', occasion_key }
 * - Beim Schließen wird onChange() aufgerufen (Chips neu rendern).
 *
 * Entwurfsmodus (opts.draft, z. B. Import-Review — das Werk gibt es noch nicht): gleiches Fenster,
 * aber nichts wird gespeichert. opts.draft ist die Zuordnung Map<key, Set<'ALL'|'A'|'B'|'C'>>;
 * Klicks ändern nur sie, onChange(draft) beim Schließen, wenn sich etwas geändert hat.
 *
 * Aufgerufen vom Behavior archive-liturgical-occasions (✏️-Button) und vom Import-Review (work-form.js).
 */

import { logger } from '/src/core/logger.js';
import { notify } from '/src/core/notifications.js';
import { escapeHtml } from '/src/core/utils.js';

const API = '/api/occasion-suggest.php';

function injectCss() {
    if (document.getElementById('occ-editor-css')) return;
    const s = document.createElement('style');
    s.id = 'occ-editor-css';
    s.textContent = `
        .occ-ed-overlay { position: fixed; inset: 0; background: rgba(0,0,0,0.5); display: flex;
            align-items: center; justify-content: center; z-index: 9500; padding: 20px; }
        .occ-ed-modal { background: #fff; border-radius: 12px; width: 560px; max-width: 96vw;
            max-height: 88vh; display: flex; flex-direction: column; box-shadow: 0 20px 60px rgba(0,0,0,0.3); overflow: hidden; }
        .occ-ed-header { display: flex; align-items: center; gap: 12px; padding: 14px 18px;
            background: linear-gradient(135deg, #4a1e5f, #6d2d87); color: #fff; }
        .occ-ed-header h3 { flex: 1; margin: 0; font-size: 16px; font-weight: 600; }
        .occ-ed-close { background: rgba(255,255,255,0.15); border: none; border-radius: 6px; color: #fff;
            width: 30px; height: 30px; font-size: 20px; cursor: pointer; }
        .occ-ed-close:hover { background: rgba(255,255,255,0.28); }
        .occ-ed-search { margin: 12px 18px 0; }
        .occ-ed-search input { width: 100%; padding: 9px 12px; border: 1px solid #ddd; border-radius: 8px;
            font-size: 14px; box-sizing: border-box; }
        .occ-ed-body { flex: 1; overflow-y: auto; padding: 12px 18px 18px; }
        .occ-ed-group { margin-top: 14px; }
        .occ-ed-group:first-child { margin-top: 4px; }
        .occ-ed-group-h { font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: .6px;
            color: #6d2d87; margin-bottom: 6px; }
        .occ-ed-row { display: flex; align-items: center; gap: 10px; padding: 7px 10px; border-radius: 8px;
            cursor: pointer; border: 1px solid transparent; }
        .occ-ed-row:hover { background: #faf5ff; }
        .occ-ed-row.on { background: #f3e8ff; border-color: #d8b4fe; }
        .occ-ed-check { width: 18px; height: 18px; border-radius: 5px; border: 2px solid #c4b5d4;
            display: flex; align-items: center; justify-content: center; font-size: 12px; color: #fff; flex-shrink: 0; }
        .occ-ed-row.on .occ-ed-check { background: #6d2d87; border-color: #6d2d87; }
        .occ-ed-label { flex: 1; font-size: 14px; color: #1e293b; }
        .occ-ed-src { font-size: 10px; text-transform: uppercase; letter-spacing: .4px; color: #94a3b8; }
        .occ-ed-cycles { display: flex; gap: 4px; flex-shrink: 0; }
        .occ-ed-chip { min-width: 30px; padding: 3px 8px; border-radius: 999px; border: 1px solid #d8b4fe;
            background: #fff; color: #6d2d87; font-size: 12px; font-weight: 600; cursor: pointer; line-height: 1.4;
            text-align: center; user-select: none; transition: background .1s, color .1s; }
        .occ-ed-chip:hover { background: #faf5ff; }
        .occ-ed-chip.on { background: #6d2d87; border-color: #6d2d87; color: #fff; }
        .occ-ed-row.busy { opacity: .5; pointer-events: none; }
        .occ-ed-empty { color: #9ca3af; font-size: 13px; padding: 20px; text-align: center; }
        .occ-ed-footer { padding: 12px 18px; border-top: 1px solid #eee; display: flex; justify-content: flex-end; }
        .occ-ed-done { background: #6d2d87; color: #fff; border: none; border-radius: 8px; padding: 8px 18px;
            font-size: 14px; font-weight: 600; cursor: pointer; }
    `;
    document.head.appendChild(s);
}

/**
 * @param {number|string|null} workId  null im Entwurfsmodus
 * @param {Function} [onChange]  wird beim Schließen aufgerufen, wenn etwas geändert wurde
 * @param {object}   [opts]
 * @param {Map}      [opts.draft]     Entwurfsmodus: Map<occasion_key, Set<'ALL'|'A'|'B'|'C'>>, wird direkt geändert
 * @param {Array}    [opts.catalog]   Anlass-Katalog, falls schon geladen
 */
export async function showOccasionEditor(workId, onChange, opts = {}) {
    const draft = opts.draft instanceof Map ? opts.draft : null;
    injectCss();
    document.getElementById('occ-ed-overlay')?.remove();

    const overlay = document.createElement('div');
    overlay.id = 'occ-ed-overlay';
    overlay.className = 'occ-ed-overlay';
    overlay.innerHTML = `
        <div class="occ-ed-modal">
            <div class="occ-ed-header">
                <h3>🗓️ Edit Assigned Sundays</h3>
                <button class="occ-ed-close" aria-label="Close">&times;</button>
            </div>
            <div class="occ-ed-search"><input type="text" placeholder="Search … (e.g. Advent, Christ the King)"></div>
            <div class="occ-ed-body"><div class="occ-ed-empty">Loading …</div></div>
            <div class="occ-ed-footer"><button class="occ-ed-done">Done</button></div>
        </div>`;
    document.body.appendChild(overlay);

    let changed = false;
    const close = () => {
        window.removeEventListener('keydown', onKey, true);
        overlay.remove();
        if (changed && typeof onChange === 'function') onChange(draft);
    };
    // ESC schliesst nur dieses Fenster — Capture auf window, damit ein darunterliegendes Modal
    // (z. B. das Import-Review ueber den modal-manager) nicht mitgeschlossen wird.
    // Wurde das Fenster anders entfernt (neues Oeffnen, Schliessen des Review darunter), darf der
    // Listener ESC nicht weiter schlucken — sonst schliesst sich danach kein Fenster mehr per ESC.
    const onKey = (e) => {
        if (!overlay.isConnected) { window.removeEventListener('keydown', onKey, true); return; }
        if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); close(); }
    };
    window.addEventListener('keydown', onKey, true);
    overlay.querySelector('.occ-ed-close').onclick = close;
    overlay.querySelector('.occ-ed-done').onclick = close;
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });

    const body = overlay.querySelector('.occ-ed-body');
    const searchInput = overlay.querySelector('.occ-ed-search input');

    try {
        const [catRes, asgRes] = await Promise.all([
            Array.isArray(opts.catalog) && opts.catalog.length ? { occasions: opts.catalog }
                : fetch(`${API}?action=occasions`, { credentials: 'same-origin' }).then(r => r.json()),
            draft ? { occasions: [] }
                : fetch(`${API}?action=assigned&work_id=${encodeURIComponent(workId)}`, { credentials: 'same-origin' }).then(r => r.json())
        ]);
        const catalog = Array.isArray(catRes.occasions) ? catRes.occasions : [];
        // key → { cycles: Set<'ALL'|'A'|'B'|'C'>, ai: bool }. 'ALL' = cycle NULL (gilt für alle Jahre).
        const assigned = new Map();
        if (draft) for (const [key, cycles] of draft) if (cycles?.size) assigned.set(key, { cycles, ai: false });
        for (const o of (asgRes.occasions || [])) {
            const key = o.occasion_key;
            const token = o.cycle ? String(o.cycle).toUpperCase() : 'ALL';
            if (!assigned.has(key)) assigned.set(key, { cycles: new Set(), ai: false });
            const entry = assigned.get(key);
            entry.cycles.add(token);
            if ((o.source || 'manual') === 'ai') entry.ai = true;
        }

        const markChanged = () => {
            changed = true;
            // Entwurf: Zuordnung zurückschreiben (leere Einträge entfernen)
            if (draft) {
                draft.clear();
                for (const [key, entry] of assigned) if (entry.cycles.size) draft.set(key, entry.cycles);
            }
        };
        renderList(body, catalog, assigned, workId, markChanged, '', !!draft);
        searchInput.addEventListener('input', () => {
            renderList(body, catalog, assigned, workId, markChanged, searchInput.value.trim().toLowerCase(), !!draft);
        });
        searchInput.focus();
    } catch (e) {
        logger.error('[OccasionEditor] load failed:', e);
        body.innerHTML = `<div class="occ-ed-empty">Couldn't load occasions.</div>`;
    }
}

function renderList(body, catalog, assigned, workId, markChanged, filter, isDraft = false) {
    const items = filter
        ? catalog.filter(o => (o.label || '').toLowerCase().includes(filter) || (o.group || '').toLowerCase().includes(filter))
        : catalog;
    if (!items.length) { body.innerHTML = `<div class="occ-ed-empty">No matches.</div>`; return; }

    const groups = [];
    const byGroup = new Map();
    for (const o of items) {
        const g = o.group || 'Other';
        if (!byGroup.has(g)) { byGroup.set(g, []); groups.push(g); }
        byGroup.get(g).push(o);
    }

    const CHIPS = ['ALL', 'A', 'B', 'C'];
    const chipLabel = (t) => t === 'ALL' ? 'All' : t;

    body.innerHTML = groups.map(g => `
        <div class="occ-ed-group">
            <div class="occ-ed-group-h">${escapeHtml(g)}</div>
            ${byGroup.get(g).map(o => {
                const entry = assigned.get(o.key);
                const cycles = entry ? entry.cycles : new Set();
                const on = cycles.size > 0;
                // Rituale (Wedding, Funeral, School Service) haben kein Lesejahr → nur „All"
                const chipSet = String(o.key).startsWith('LITYEAR/') ? ['ALL'] : CHIPS;
                const chips = chipSet.map(t =>
                    `<span class="occ-ed-chip${cycles.has(t) ? ' on' : ''}" data-cycle="${t}">${chipLabel(t)}</span>`
                ).join('');
                return `<div class="occ-ed-row${on ? ' on' : ''}" data-key="${escapeHtml(o.key)}">
                    <span class="occ-ed-label">${escapeHtml(o.label)}</span>
                    ${entry && entry.ai ? '<span class="occ-ed-src">AI</span>' : ''}
                    <span class="occ-ed-cycles">${chips}</span>
                </div>`;
            }).join('')}
        </div>`).join('');

    body.querySelectorAll('.occ-ed-chip').forEach(chip => {
        chip.onclick = (e) => {
            e.stopPropagation();
            const row = chip.closest('.occ-ed-row');
            toggleCycle(row, chip.dataset.cycle, assigned, workId, markChanged, isDraft);
        };
    });
}

/**
 * Schaltet eine Lesejahr-Zuordnung (All/A/B/C) eines Anlasses um.
 * „All" (= cycle NULL) und die spezifischen Lesejahre schließen sich gegenseitig aus:
 * Aktivieren eines Lesejahres entfernt „All" (und umgekehrt).
 */
async function toggleCycle(row, token, assigned, workId, markChanged, isDraft = false) {
    const key = row.dataset.key;
    const entry = assigned.get(key) || { cycles: new Set(), ai: false };
    const cycles = entry.cycles;
    const cycleVal = (t) => t === 'ALL' ? null : t;

    // Entwurf: nichts speichern, nur die Zuordnung im Fenster ändern
    const apply = (t) => isDraft ? {} : postJson({ action: 'apply', work_id: Number(workId),
        occasions: [{ occasion_key: key, cycle: cycleVal(t), source: 'manual', confidence: 'high' }] });
    const unassign = (t) => isDraft ? {} : postJson({ action: 'unassign', work_id: Number(workId), occasion_key: key, cycle: cycleVal(t) });

    row.classList.add('busy');
    try {
        if (cycles.has(token)) {
            // Aktiv → ausschalten (nur dieses Lesejahr bzw. „All").
            const r = await unassign(token); if (r.error) throw new Error(r.error);
            cycles.delete(token);
        } else if (token === 'ALL') {
            // „All" an → vorhandene spezifische Lesejahre entfernen, dann NULL-Zeile setzen.
            for (const t of ['A', 'B', 'C']) { if (cycles.has(t)) { const r = await unassign(t); if (r.error) throw new Error(r.error); cycles.delete(t); } }
            const r = await apply('ALL'); if (r.error) throw new Error(r.error);
            cycles.add('ALL');
        } else {
            // Spezifisches Lesejahr an → „All" weg, dann dieses Lesejahr setzen.
            if (cycles.has('ALL')) { const r = await unassign('ALL'); if (r.error) throw new Error(r.error); cycles.delete('ALL'); }
            const r = await apply(token); if (r.error) throw new Error(r.error);
            cycles.add(token);
        }
        assigned.set(key, entry);
        // Zeile neu zeichnen (Chips + on-Status)
        row.classList.toggle('on', cycles.size > 0);
        row.querySelectorAll('.occ-ed-chip').forEach(c => c.classList.toggle('on', cycles.has(c.dataset.cycle)));
        markChanged();
    } catch (e) {
        logger.error('[OccasionEditor] toggle failed:', e);
        notify.error('Couldn\'t save change');
    } finally {
        row.classList.remove('busy');
    }
}

async function postJson(payload) {
    const r = await fetch(API, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(payload)
    });
    return r.json().catch(() => ({ error: `HTTP ${r.status}` }));
}
