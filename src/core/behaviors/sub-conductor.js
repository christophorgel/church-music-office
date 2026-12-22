/**
 * src/core/behaviors/sub-conductor.js — „🎼 Substitute conductor" im Proben-Fenster (22.11.2026).
 *
 * Kleiner Knopf in der Kopfzeile: öffnet ein Fenster, in dem die Dirigier-Vertretung dieser Probe
 * gewählt wird (Dienste.SubConductorID, Migration 240). Die Abrechnung (api/timesheets-lib.php) zahlt
 * die Vertretung als „Substitute Conductor" zu ihrem Satz (Code 3); die reguläre Chorleitung bekommt
 * für diesen Termin keine Zeile.
 */
import { behaviorRegistry } from '/src/core/behavior-registry.js';
import { dataService } from '/src/core/data-service.js';
import { notify } from '/src/core/notifications.js';
import { logger } from '/src/core/logger.js';
import { modalManager } from '/src/components/modal-manager.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uidOf = (u) => u?.id ?? u?.BenutzerID;
const fullName = (u) => `${u?.Vorname || ''} ${u?.Nachname || ''}`.trim();
const isActive = (u) => u && (u.Aktiv === undefined || u.Aktiv === null || u.Aktiv === true || Number(u.Aktiv) === 1);

async function loadUsers() {
    try { return await dataService.load('Benutzer'); } catch { return dataService.get('Benutzer') || []; }
}

function buttonLabel(name) {
    return name ? `\u{1F3BC} Substitute: ${esc(name)}` : '\u{1F3BC} Substitute conductor';
}

/** Auswahl-Fenster. Resolved mit der Benutzer-ID (Zahl), 0 = keine Vertretung, null = Abbruch. */
function promptSubConductor(users, currentId) {
    return new Promise((resolve) => {
        const list = users.filter(u => isActive(u) || String(uidOf(u)) === String(currentId))
            .filter(u => fullName(u))
            .sort((a, b) => (a.Nachname || '').localeCompare(b.Nachname || '') || (a.Vorname || '').localeCompare(b.Vorname || ''));
        const wrap = document.createElement('div');
        wrap.className = 'mm-modal anthem-reh-prompt subcond-prompt';
        wrap.innerHTML = `
            <div class="arp-title">Substitute conductor</div>
            <div class="arp-sub">Who conducts this rehearsal instead of the choir director? The substitute is paid at their own conductor rate; the regular director gets no payroll line for this date.</div>
            <select class="subcond-select" style="width:100%;height:38px;border:1px solid var(--hairline,#e2e8f0);border-radius:9px;padding:0 10px;font-size:14px;margin-bottom:16px;">
                <option value="0">— No substitute (regular director) —</option>
                ${list.map(u => `<option value="${esc(uidOf(u))}"${String(uidOf(u)) === String(currentId) ? ' selected' : ''}>${esc(u.Nachname || '')}, ${esc(u.Vorname || '')}</option>`).join('')}
            </select>
            <div class="arp-actions">
                <button type="button" class="arp-cancel">Cancel</button>
                <button type="button" class="arp-ok">Save</button>
            </div>`;
        document.body.appendChild(wrap);
        const sel = wrap.querySelector('.subcond-select');
        let settled = false;
        const done = (val) => { if (settled) return; settled = true; modalManager.close(wrap); wrap.remove(); resolve(val); };
        wrap.querySelector('.arp-cancel').addEventListener('click', () => done(null));
        wrap.querySelector('.arp-ok').addEventListener('click', () => done(Number(sel.value) || 0));
        modalManager.open(wrap, { closeOnBackdrop: true, closeOnEsc: true, onClose: () => done(null) });
        requestAnimationFrame(() => sel.focus());
    });
}

behaviorRegistry['sub-conductor'] = {
    label: 'Substitute conductor',
    description: 'Header button: choose who conducts this rehearsal instead of the choir director (paid as Substitute Conductor).',
    hasButton: true,
    defaultPosition: 'header',
    params: {},
    async init(ctx) {
        const btn = ctx.dlg.querySelector(`#btn${ctx.prefix.charAt(0).toUpperCase() + ctx.prefix.slice(1)}SubConductor`);
        if (!btn) return;
        const rec = ctx.record || {};
        const serviceId = rec.id || ctx.service?.id;
        if (!serviceId) { btn.hidden = true; return; }
        let current = Number(rec.SubConductorID) || 0;
        let users = await loadUsers();
        const nameOf = (id) => fullName(users.find(u => String(uidOf(u)) === String(id)));
        const paint = () => {
            btn.innerHTML = buttonLabel(current ? nameOf(current) : '');
            btn.classList.toggle('primary', !!current);
            btn.classList.toggle('ghost', !current);
        };
        paint();
        if (ctx.isViewOnly) { btn.disabled = true; return; }
        btn.onclick = async () => {
            const choice = await promptSubConductor(users, current);
            if (choice === null || choice === current) return;
            btn.disabled = true;
            try {
                const fields = { SubConductorID: choice || null };
                const res = await fetch(`/api/db-proxy.php?table=Dienste&id=${encodeURIComponent(serviceId)}`, {
                    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fields })
                });
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                current = choice;
                rec.SubConductorID = choice || null;
                dataService.updateLocalRecord('Dienste', serviceId, fields);
                paint();
                notify.success(choice ? `Substitute conductor: ${nameOf(choice)}` : 'Substitute conductor removed');
            } catch (e) {
                logger.error('[sub-conductor] save failed', e);
                notify.error('Could not save the substitute conductor: ' + e.message);
            } finally { btn.disabled = false; }
        };
    }
};
