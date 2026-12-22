/**
 * src/core/behaviors/last-changed.js — „Last changed <when> by <who>" (18.10.2026, I-60 Light).
 * Eine dezente Zeile unten im Dienst-Dialog (Footer links) und im Werk-Dialog (Ende des Inhalts) aus
 * created_at/created_by und modified_at/modified_by des Datensatzes. db-proxy (api/sql-client.php) schreibt
 * beide Stempel mit church_utc_stamp(), also UTC → formatInstant(…, 'UTC') zeigt sie in der Pfarrei-Zeit.
 * modified_by ist die E-Mail des Benutzers; steht sie in den Benutzerdaten, erscheint der Name.
 * Self-registering; der Renderer hängt das Behavior an jedes Dienst- und Werk-Layout.
 * Dahinter der Link „History" (I-60): Verlauf aus _activity_log mit Restore je Feld (src/core/record-history.js).
 */
import { behaviorRegistry } from '/src/core/behavior-registry.js';
import { dataService } from '/src/core/data-service.js';
import { escapeHtml as esc } from '/src/core/utils.js';
import { formatInstant } from '/src/core/parish-time.js';

/** Der Anzeigename zu einer E-Mail (modified_by) aus den geladenen Benutzern, sonst der Rohwert. */
export function userDisplayName(login, users) {
    const raw = String(login || '').trim();
    if (raw === '') return '';
    const u = (users || []).find(x => String(x.Email || '').trim().toLowerCase() === raw.toLowerCase());
    const name = u ? `${u.Vorname || ''} ${u.Nachname || ''}`.trim() : '';
    return name || raw;
}

/** Die Stempel eines Datensatzes, egal ob flach (_meta) oder als Ninox-Record (createdAt …) oder als Spalten. */
export function recordStamps(rec) {
    const m = rec?._meta || rec || {};
    return {
        createdAt: m.createdAt ?? rec?.created_at ?? null,
        createdBy: m.createdBy ?? rec?.created_by ?? null,
        modifiedAt: m.modifiedAt ?? rec?.modified_at ?? null,
        modifiedBy: m.modifiedBy ?? rec?.modified_by ?? null,
    };
}

function line(label, at, by, users) {
    const when = at ? formatInstant(at, undefined, 'UTC') : '';
    if (!when) return '';
    const who = userDisplayName(by, users);
    return `${label} ${when}${who ? ` by ${who}` : ''}`;
}

behaviorRegistry['last-changed'] = {
    label: 'Last changed',
    description: 'Shows when and by whom the record was last changed (and created) at the bottom of the dialog.',
    params: {},
    async init(ctx) {
        const stamps = recordStamps(ctx.record);
        if (!stamps.modifiedAt && !stamps.createdAt) return;
        const host = ctx.isArchive
            ? ctx.dlg.querySelector(`.${ctx.layout?.name}-detail-body`)
            : ctx.dlg.querySelector('.modal-ft .footer-actions-left');
        if (!host) return;
        host.querySelector('.last-changed')?.remove();   // der Dialog wird wiederverwendet
        const users = await dataService.load('Benutzer').catch(() => dataService.get('Benutzer') || []);
        if (!host.isConnected) return;
        const parts = [line('Last changed', stamps.modifiedAt, stamps.modifiedBy, users)];
        // „Created" nur, wenn es etwas anderes sagt als „Last changed"
        if (stamps.createdAt && (stamps.createdAt !== stamps.modifiedAt || stamps.createdBy !== stamps.modifiedBy)) {
            parts.push(line('Created', stamps.createdAt, stamps.createdBy, users));
        }
        const text = parts.filter(Boolean).join(' · ');
        if (!text) return;
        const el = document.createElement('div');
        el.className = 'last-changed';
        el.style.cssText = 'font-size:11px;color:var(--color-text-muted,#94A3B8);display:flex;align-items:baseline;min-width:0;'
            + (ctx.isArchive ? 'padding:10px 20px 4px;justify-content:flex-end;' : 'margin-left:4px;');
        el.title = text;   // „Created …" nur noch im Tooltip — die Zeile war zu lang für die Fußleiste (25.10.2026)
        const shown = parts.filter(Boolean)[0];
        el.innerHTML = `<span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0">${esc(shown)}</span>`;
        // „History" (I-60, src/core/record-history.js): Verlauf mit vorher → nachher und Restore je Feld
        const table = ctx.isArchive ? 'Works' : 'Dienste';
        const id = ctx.isArchive ? ctx.workId : (ctx.service?.id ?? ctx.record?.id);
        if (id) {
            const link = document.createElement('button');
            link.type = 'button';
            link.className = 'last-changed-history';
            link.textContent = 'History';
            link.title = 'Who changed what, and when';
            link.style.cssText = 'flex-shrink:0;margin-left:6px;padding:0;border:none;background:none;font:inherit;color:var(--brand-gold,#B8860B);cursor:pointer;text-decoration:underline;';
            link.addEventListener('click', async (ev) => {
                ev.preventDefault();
                ev.stopPropagation();
                const { openRecordHistory } = await import('/src/core/record-history.js');
                const title = ctx.isArchive ? (ctx.record?.Title ?? ctx.record?.fields?.Title ?? '')
                    : [ctx.dlg.querySelector('.header-date')?.textContent?.trim(), ctx.dlg.querySelector('.header-time')?.textContent?.trim()].filter(Boolean).join(' · ');
                openRecordHistory({
                    table, id, layout: ctx.layout, title, readOnly: !!ctx.isViewOnly,
                    // Nach dem Zurückschreiben den offenen Dialog mit dem gespeicherten Stand neu öffnen
                    onRestored: async () => {
                        const r = await import('/src/core/ModalLayoutRenderer.js');
                        if (ctx.isArchive) { ctx.closeFn?.(); await r.openWorkDetailById(id); }
                        else await r.showFromLayout(ctx.layout, ctx.service, false);
                    },
                });
            });
            el.appendChild(link);
        }
        host.appendChild(el);
    }
};
