/**
 * src/core/record-history.js — „History" eines Dienstes oder Werks (I-60, 18.10.2026).
 * Geöffnet aus der „Last changed"-Zeile (behaviors/last-changed.js). Zeitleiste aus api/record-history.php:
 * wann, wer, welche Felder „vorher → nachher". „Restore" schreibt EIN Feld auf seinen früheren Wert zurück,
 * über denselben Weg wie der Dialog (dataService.update → db-proxy; der Schritt steht danach selbst im Verlauf),
 * und lädt den offenen Dialog neu (opts.onRestored).
 * Seit 18.10.2026 loggen alle Schreibwege (api/activity-log.php, auch iPad-App, Wedding-Portal, Rehearsal-Autofill …); davor nur die Dialoge.
 */
import { modalManager } from '/src/components/modal-manager.js';
import { dataService } from '/src/core/data-service.js';
import { confirm } from '/src/core/confirmDialog.js';
import { notify } from '/src/core/notifications.js';
import { escapeHtml as esc } from '/src/core/utils.js';
import { formatInstant } from '/src/core/parish-time.js';

/** Feld-Bezeichnungen aus dem Layout (dbKey → label), sonst lesbar gemachter Spaltenname. */
export function fieldLabels(layout) {
    const map = {};
    for (const s of layout?.sections || []) {
        for (const f of s.fields || []) {
            const key = f.dbKey || f.id;
            if (key && f.label && !map[key]) map[key] = f.label;
        }
    }
    return map;
}
const FIXED_LABELS = {
    BenutzerID: 'Cantor', OrganistID: 'Organist', Datum: 'Date', Uhrzeit: 'Time', EndTime: 'End time', Feast: 'Title / feast',
    Bemerkung: 'Notes', Auswahl: 'Service type', CantorStipend: 'Cantor stipend', OrganistStipend: 'Organist stipend',
    NoCantor: 'No cantor', NoOrganist: 'No organist', WithChoir: 'With choir', ComposerID: 'Composer', CategoryID: 'Category',
    LanguageID: 'Language', ParentWorkID: 'Collection', AlleluiaRefrain: 'Alleluia refrain', RehearsalsNeeded: 'Rehearsals needed',
};
function labelFor(field, labels) {
    return labels[field] || FIXED_LABELS[field] || String(field).replace(/([a-z])([A-Z])/g, '$1 $2').replace(/ID$/, '').trim();
}

/** Ein Wert zum Lesen: Name aus dem Server (beforeText/afterText), sonst der Rohwert; leer = „empty". */
function valueHtml(raw, text) {
    if (text) return esc(text);
    if (raw === null || raw === undefined || String(raw).trim() === '') return '<span class="rh-empty">empty</span>';
    if (raw === true) return 'yes';
    if (raw === false) return 'no';
    const s = String(raw);
    return esc(s.length > 160 ? `${s.slice(0, 160)}…` : s);
}
const same = (a, b) => String(a ?? '').trim() === String(b ?? '').trim();

function ensureStyle() {
    if (document.getElementById('record-history-css')) return;
    const s = document.createElement('style');
    s.id = 'record-history-css';
    s.textContent = `
    .rh-modal .rh-box{width:720px;max-width:100%;max-height:calc(100dvh - 16px);display:flex;flex-direction:column;background:var(--page-bg,#F2F2F7);color:var(--navy,#1E3A5F);border:1px solid var(--hairline,rgba(0,0,0,.08));border-radius:var(--radius-card,12px);overflow:hidden;box-shadow:0 18px 48px rgba(0,0,0,.28)}
    .rh-modal .rh-hd{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:14px 18px;background:var(--card-bg,#fff);border-bottom:1px solid var(--hairline,rgba(0,0,0,.08))}
    .rh-modal .rh-title{font-size:var(--fs-headline,17px);font-weight:var(--fw-headline,600)}
    .rh-modal .rh-sub{font-size:var(--fs-caption,12px);color:var(--slate,#475569)}
    .rh-modal .rh-x{flex-shrink:0;width:32px;height:32px;background:var(--nested-bg,#F7F7FA);border:none;border-radius:50%;font-size:20px;line-height:1;cursor:pointer;color:var(--slate,#475569)}
    .rh-modal .rh-x:hover{background:var(--color-error-bg,rgba(220,38,38,.10));color:var(--red,#DC2626)}
    .rh-modal .rh-bd{padding:14px 18px 18px;overflow-y:auto;display:flex;flex-direction:column;gap:10px}
    .rh-modal .rh-entry{background:var(--card-bg,#fff);border:1px solid var(--hairline,rgba(0,0,0,.08));border-radius:var(--radius-nested,10px);padding:10px 14px}
    .rh-modal .rh-when{font-size:var(--fs-caption,12px);color:var(--slate,#475569);margin-bottom:6px}
    .rh-modal .rh-when b{color:var(--navy,#1E3A5F);font-weight:600}
    .rh-modal .rh-change{display:flex;align-items:baseline;gap:8px;padding:4px 0;font-size:13px;flex-wrap:wrap}
    .rh-modal .rh-change + .rh-change{border-top:1px solid var(--hairline,rgba(0,0,0,.08))}
    .rh-modal .rh-field{font-weight:600;min-width:140px}
    .rh-modal .rh-old{color:var(--slate,#475569);text-decoration:line-through}
    .rh-modal .rh-empty,.rh-modal .rh-unknown{color:var(--color-text-muted,#94A3B8);font-style:italic;text-decoration:none}
    .rh-modal .rh-restore{margin-left:auto;font-size:12px;padding:2px 10px;border-radius:var(--radius-pill,9999px);border:1px solid var(--hairline,rgba(0,0,0,.12));background:var(--nested-bg,#F7F7FA);color:var(--navy,#1E3A5F);cursor:pointer}
    .rh-modal .rh-restore:hover{border-color:var(--brand-gold,#C9A227)}
    .rh-modal .rh-note{font-size:var(--fs-caption,12px);color:var(--slate,#475569);line-height:1.4}`;
    document.head.appendChild(s);
}

function entryHtml(e, labels, canRestore, current) {
    const when = e.at ? formatInstant(e.at, undefined, 'UTC') : '';
    const what = e.action === 'create' ? 'Created' : e.action === 'delete' ? 'Deleted' : 'Changed';
    const rows = e.changes.map((c, i) => {
        const before = c.beforeKnown ? valueHtml(c.before, c.beforeText) : '<span class="rh-unknown">earlier value not recorded</span>';
        const showRestore = canRestore && e.action === 'update' && c.beforeKnown && c.restorable && !same(current[c.field], c.before);
        return `<div class="rh-change">
            <span class="rh-field">${esc(labelFor(c.field, labels))}</span>
            ${e.action === 'create' ? '' : `<span class="rh-old">${before}</span><span>→</span>`}
            <span>${valueHtml(c.after, c.afterText)}</span>
            ${showRestore ? `<button type="button" class="rh-restore" data-entry="${e.id}" data-i="${i}" title="Set this field back to the value before this change">Restore</button>` : ''}
        </div>`;
    }).join('');
    return `<div class="rh-entry"><div class="rh-when"><b>${what}</b> ${esc(when)}${e.byName ? ` · ${esc(e.byName)}` : ''}</div>${rows}</div>`;
}

/**
 * opts: table ('Dienste' | 'Works'), id, layout (für die Feldnamen), title (Untertitel),
 * readOnly (kein Restore, z. B. Dienst nur zur Ansicht), onRestored() (Dialog neu laden).
 */
export async function openRecordHistory({ table, id, layout = null, title = '', readOnly = false, onRestored = null }) {
    ensureStyle();
    const labels = fieldLabels(layout);
    const wrap = document.createElement('div');
    wrap.className = 'rh-modal';
    wrap.style.cssText = 'position:fixed;inset:0;display:flex;align-items:center;justify-content:center;padding:8px 20px;';
    wrap.innerHTML = `<div class="rh-box">
        <div class="rh-hd"><div><div class="rh-title">History</div>${title ? `<div class="rh-sub">${esc(title)}</div>` : ''}</div>
            <button type="button" class="rh-x" aria-label="Close">&times;</button></div>
        <div class="rh-bd"><div class="rh-note">Loading…</div></div></div>`;
    document.body.appendChild(wrap);
    const close = () => modalManager.close(wrap);
    wrap.addEventListener('click', ev => { if (ev.target === wrap) close(); });
    wrap.querySelector('.rh-x').onclick = close;
    modalManager.open(wrap, { closeOnBackdrop: true, closeOnEsc: true, anchorToPrevious: false, onClose: el => el.remove() });

    const body = wrap.querySelector('.rh-bd');
    let data;
    try {
        const res = await fetch(`/api/record-history.php?table=${encodeURIComponent(table)}&id=${encodeURIComponent(id)}`, { credentials: 'same-origin' });
        data = await res.json();
        if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
    } catch (err) {
        body.innerHTML = `<div class="rh-note">The history could not be loaded (${esc(err.message)}).</div>`;
        return;
    }
    const canRestore = !!data.canRestore && !readOnly;
    const current = data.current || {};
    const entries = data.entries || [];
    body.innerHTML = (entries.length
        ? entries.map(e => entryHtml(e, labels, canRestore, current)).join('')
        : '<div class="rh-note">No changes recorded yet.</div>')
        + `<div class="rh-note">Changes saved in this dialog are recorded since late September 2026, changes from the iPad app, the wedding portal and automatic steps since October 18, 2026.${data.truncated ? ' Only the first 2,000 changes are shown.' : ''}</div>`;

    body.addEventListener('click', async ev => {
        const btn = ev.target.closest('.rh-restore');
        if (!btn) return;
        const entry = entries.find(x => String(x.id) === btn.dataset.entry);
        const c = entry?.changes[Number(btn.dataset.i)];
        if (!c) return;
        const label = labelFor(c.field, labels);
        const shown = c.beforeText || (c.before === null || String(c.before).trim() === '' ? 'empty' : String(c.before));
        const ok = await confirm({
            title: 'Restore value',
            message: `Set “${label}” back to “${shown}”?`,
            details: 'The dialog reloads afterwards; changes you have not saved there yet are discarded.',
            confirmText: 'Restore',
        });
        if (!ok) return;
        btn.disabled = true;
        const saved = await dataService.update(table, id, { [c.field]: c.before });
        if (!saved) { btn.disabled = false; notify.error('Could not restore the value'); return; }
        notify.success(`“${label}” restored`);
        close();
        if (typeof onRestored === 'function') await onRestored();
    });
}
