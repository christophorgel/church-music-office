/**
 * /modale/W9Vault.js — W-9 im Benutzer-Fenster (Payment paperwork), seit 18.11.2026.
 * Nur für den obersten Admin (permissions.Superuser); der Server prüft das selbst (api/w9.php).
 * Die Datei wird verschlüsselt gespeichert; Öffnen holt sie per fetch (mit CSRF-Token, no-store)
 * und zeigt sie als Blob in einem neuen Fenster, das Blob wird nach einer Minute verworfen.
 */
import { escapeHtml } from '/src/core/utils.js';
import { notify } from '/src/core/notifications.js';
import { authService } from '/src/core/auth-service.js';
import { confirm } from '/src/core/confirmDialog.js';
import { formatInstant } from '/src/core/parish-time.js';

const API = '/api/w9.php';
const MAX_BYTES = 8 * 1024 * 1024;

export function canUseW9Vault() {
    return authService.getPermissions?.()?.Superuser === true;
}

export function w9VaultHtml() {
    if (!canUseW9Vault()) return '';
    return `<div class="uef-w9" id="uefW9" style="margin-top:8px;">
        <div class="uef-w9-status" style="font-size:0.85rem;color:var(--text-secondary,#475569);">Loading W-9…</div>
        <div class="uef-w9-actions" style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px;"></div>
        <input type="file" id="uefW9File" accept="application/pdf,image/jpeg,image/png" hidden>
        <details class="uef-w9-log" style="margin-top:6px;font-size:0.78rem;color:#64748b;" hidden><summary>Access log</summary><ul style="margin:4px 0 0 16px;padding:0;"></ul></details>
    </div>`;
}

function headers(extra = {}) {
    const h = { ...extra };
    const t = authService.getCsrfToken?.();
    if (t) h['X-CSRF-Token'] = t;
    return h;
}

async function api(url, opts = {}) {
    const r = await fetch(url, { credentials: 'same-origin', cache: 'no-store', ...opts, headers: headers(opts.headers) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d?.error || `HTTP ${r.status}`);
    return d;
}

// Zeitpunkte schreibt api/w9.php mit UTC_TIMESTAMP()
const fmtWhen = (s) => formatInstant(s, undefined, 'UTC') || String(s || '');

export function mountW9Vault(root, userId, { onChange } = {}) {
    const box = root.querySelector('#uefW9');
    if (!box || !userId) { if (box) box.remove(); return; }
    const status = box.querySelector('.uef-w9-status');
    const actions = box.querySelector('.uef-w9-actions');
    const input = box.querySelector('#uefW9File');
    const logBox = box.querySelector('.uef-w9-log');
    let doc = null;

    const render = (log = []) => {
        status.innerHTML = doc
            ? `🔒 <b>W-9 stored encrypted</b> — ${escapeHtml(doc.FileName)} (${Math.max(1, Math.round(doc.FileSize / 1024))} KB), uploaded ${escapeHtml(fmtWhen(doc.UploadedAt))}`
            : 'No W-9 uploaded yet.';
        actions.innerHTML = (doc ? `<button type="button" class="btn ghost" data-w9="view">👁 Open</button>` : '')
            + `<button type="button" class="btn ghost" data-w9="upload">📎 ${doc ? 'Replace' : 'Upload W-9'}</button>`
            + (doc ? `<button type="button" class="btn ghost" data-w9="delete" style="color:#b91c1c;">🗑 Delete</button>` : '');
        logBox.hidden = !log.length;
        logBox.querySelector('ul').innerHTML = log.map(l => `<li>${escapeHtml(fmtWhen(l.At))} — ${escapeHtml(l.Action)} by ${escapeHtml(l.ActorLogin)}</li>`).join('');
    };

    const load = async () => {
        try {
            const d = await api(`${API}?action=status&userId=${encodeURIComponent(userId)}`);
            doc = d.doc; render(d.log || []);
        } catch (e) { status.textContent = `W-9: ${e.message}`; actions.innerHTML = ''; }
    };

    const open = async () => {
        const win = window.open('', '_blank');
        try {
            const r = await fetch(`${API}?action=file&userId=${encodeURIComponent(userId)}`, { credentials: 'same-origin', cache: 'no-store', headers: headers() });
            if (!r.ok) { const d = await r.json().catch(() => ({})); throw new Error(d?.error || `HTTP ${r.status}`); }
            const url = URL.createObjectURL(await r.blob());
            if (win) win.location.href = url; else window.location.assign(url);
            setTimeout(() => URL.revokeObjectURL(url), 60000);
            load();
        } catch (e) { if (win) win.close(); notify.error(`Could not open the W-9: ${e.message}`); }
    };

    const upload = async (file) => {
        if (!file) return;
        if (file.size > MAX_BYTES) return notify.error('The W-9 is larger than 8 MB.');
        if (!/^(application\/pdf|image\/jpeg|image\/png)$/.test(file.type) && !/\.(pdf|jpe?g|png)$/i.test(file.name)) return notify.error('Please upload a PDF, JPG or PNG.');
        const fd = new FormData();
        fd.append('action', 'upload'); fd.append('userId', String(userId)); fd.append('file', file);
        status.textContent = 'Encrypting and storing…';
        try {
            await api(API, { method: 'POST', body: fd });
            notify.success('W-9 stored encrypted.');
            onChange?.(true);
        } catch (e) { notify.error(`W-9 upload failed: ${e.message}`); }
        input.value = '';
        load();
    };

    actions.addEventListener('click', async (e) => {
        const b = e.target.closest('[data-w9]');
        if (!b) return;
        e.preventDefault();
        if (b.dataset.w9 === 'view') open();
        else if (b.dataset.w9 === 'upload') input.click();
        else if (b.dataset.w9 === 'delete') {
            if (!await confirm('Delete this W-9 for good? The encrypted file is overwritten and removed.')) return;
            try { await api(API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'delete', userId }) }); notify.success('W-9 deleted.'); onChange?.(false); }
            catch (err) { notify.error(`Could not delete: ${err.message}`); }
            load();
        }
    });
    input.addEventListener('change', () => upload(input.files?.[0]));
    load();
}
