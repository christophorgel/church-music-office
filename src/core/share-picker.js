/**
 * /src/core/share-picker.js — „Shared with" für Meetings (OLQA, 27.09.2026)
 *
 * Ein Meeting sieht nur, wer es angelegt hat (Meetings.Owner) und wer in Meetings.SharedWith
 * steht — im Year Calendar wie im Kalender-Feed (Server-Regel: api/table-acl.php aclMeetingVisible).
 * SharedWith ist eine Komma-Liste von Tokens:
 *   user:<BenutzerID>   einzelne Person
 *   staff               alle mit Benutzer.Staff (heute und künftig)
 *   choir:<ChoirID>     alle aktiven Mitglieder einer Chorgruppe
 */

import { dataService } from '/src/core/data-service.js';
import { escapeHtml } from '/src/core/utils.js';

const pick = (r) => r?.fields || r || {};
const idOf = (r) => String(r?.id ?? pick(r).id ?? pick(r).BenutzerID ?? pick(r).ChoirsID ?? '');

/** Tokens aus dem Spaltenwert. */
function parseShare(value) {
    return new Set(String(value || '').split(',').map(t => t.trim().toLowerCase()).filter(Boolean));
}

/** Aktive Personen + Chorgruppen für die Auswahl und die Anzeige. */
export async function loadShareOptions() {
    const [users, choirs] = await Promise.all([
        dataService.load('Benutzer').catch(() => []),
        dataService.load('Choirs').catch(() => []),
    ]);
    const people = (users || []).map(u => {
        const f = pick(u);
        const aktiv = f.Aktiv == null ? true : !!Number(f.Aktiv);
        const name = `${f.Vorname || ''} ${f.Nachname || ''}`.trim();
        return aktiv && name ? { id: idOf(u), name, staff: !!Number(f.Staff) } : null;
    }).filter(Boolean).sort((a, b) => a.name.localeCompare(b.name));
    const groups = (choirs || []).map(c => ({ id: idOf(c), name: String(pick(c).Name || '').trim() }))
        .filter(g => g.id && g.name).sort((a, b) => a.name.localeCompare(b.name));
    return { people, groups };
}

/** Kurzbeschreibung für die Meeting-Zeile in Services („Staff · Name"). */
export function describeShare(value, opts, { ownerId = '', meId = '' } = {}) {
    const t = parseShare(value);
    const parts = [];
    if (t.has('all')) parts.push('Everyone');
    if (t.has('staff')) parts.push('Staff');
    for (const g of opts?.groups || []) if (t.has(`choir:${g.id}`)) parts.push(g.name);
    for (const p of opts?.people || []) if (t.has(`user:${p.id}`) && p.id !== String(meId)) parts.push(p.name);
    if (!parts.length) return String(ownerId) === String(meId) ? 'Only me' : '';
    return parts.join(' · ');
}

let styled = false;
function ensureStyle() {
    if (styled) return;
    styled = true;
    const s = document.createElement('style');
    s.textContent = `
    .shp { display: flex; flex-direction: column; gap: 6px; }
    .shp-label { font-size: 12px; font-weight: 600; color: #475569; }
    .shp-groups { display: flex; flex-wrap: wrap; gap: 6px; }
    .shp-chip { display: inline-flex; align-items: center; gap: 5px; padding: 3px 10px; border: 1px solid #cbd5e1;
        border-radius: 999px; font-size: 12px; cursor: pointer; user-select: none; background: #fff; }
    .shp-chip:has(input:checked) { background: #eef2ff; border-color: #6366f1; color: #3730a3; }
    .shp-chip input { margin: 0; }
    .shp-search { width: 100%; padding: 6px 9px; border: 1px solid #cbd5e1; border-radius: 8px; font: inherit; font-size: 13px; }
    .shp-people { max-height: 170px; overflow-y: auto; border: 1px solid #e2e8f0; border-radius: 8px; padding: 4px; }
    .shp-person { display: flex; align-items: center; gap: 7px; padding: 4px 6px; border-radius: 6px; font-size: 13px; cursor: pointer; }
    .shp-person:hover { background: #f8fafc; }
    .shp-person input { margin: 0; }
    .shp-hint { font-size: 11px; color: #64748b; }
    .shp[aria-disabled="true"] { opacity: .6; pointer-events: none; }`;
    document.head.appendChild(s);
}

/**
 * Auswahl in `container` rendern. opts = loadShareOptions(); value = SharedWith; meId wird
 * nicht angeboten (der Ersteller sieht seine Termine immer).
 */
export function renderSharePicker(container, opts, value, { meId = '', disabled = false, hint = '' } = {}) {
    ensureStyle();
    const t = parseShare(value);
    const chip = (token, label) =>
        `<label class="shp-chip"><input type="checkbox" data-token="${escapeHtml(token)}"${t.has(token) ? ' checked' : ''}> ${escapeHtml(label)}</label>`;
    const people = (opts?.people || []).filter(p => p.id !== String(meId));
    container.innerHTML = `
        <div class="shp"${disabled ? ' aria-disabled="true"' : ''}>
            <div class="shp-label">Shared with</div>
            <div class="shp-groups">${chip('staff', 'Staff')}${(opts?.groups || []).map(g => chip(`choir:${g.id}`, g.name)).join('')}</div>
            <input type="text" class="shp-search" placeholder="Add people — type a name…">
            <div class="shp-people">${people.map(p => `
                <label class="shp-person" data-name="${escapeHtml(p.name.toLowerCase())}">
                    <input type="checkbox" data-token="user:${escapeHtml(p.id)}"${t.has(`user:${p.id}`) ? ' checked' : ''}> ${escapeHtml(p.name)}
                </label>`).join('')}</div>
            <div class="shp-hint">${escapeHtml(hint || 'Only you and the people and groups selected here see this meeting — in Services and in their calendar feed.')}</div>
        </div>`;
    const search = container.querySelector('.shp-search');
    const sortChecked = () => {
        // Ausgewählte Personen nach oben, damit man sieht, wer dabei ist
        const box = container.querySelector('.shp-people');
        [...box.children].sort((a, b) => (b.querySelector('input').checked - a.querySelector('input').checked)
            || a.dataset.name.localeCompare(b.dataset.name)).forEach(el => box.appendChild(el));
    };
    search.addEventListener('input', () => {
        const q = search.value.trim().toLowerCase();
        container.querySelectorAll('.shp-person').forEach(el => { el.style.display = !q || el.dataset.name.includes(q) ? '' : 'none'; });
    });
    sortChecked();
}

/** SharedWith-Wert aus der Auswahl (null = nur der Ersteller). */
export function readSharePicker(container) {
    const tokens = [...container.querySelectorAll('input[data-token]:checked')].map(i => i.dataset.token);
    return tokens.length ? tokens.join(',') : null;
}
