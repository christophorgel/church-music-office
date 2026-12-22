/**
 * /src/core/google-sending.js — Mails, die jemand selbst schreibt, gehen seit 04.10.2026 nur vom eigenen
 * Google-Konto raus (api/user-gmail.php). Ohne Verbindung: Hinweis mit „Connect Google“ statt Senden.
 */
import { authService } from '/src/core/auth-service.js';
import { escapeHtml } from '/src/core/utils.js';

// Eigenes Google-Konto oder — in der Benutzerverwaltung erlaubt — das Standardkonto der Instanz
const isGoogleSendingConnected = () => !!(authService.getUser()?.gmail?.connected || authService.getUser()?.gmail?.standard);

/** Server-Fehler „kein/abgelaufenes Google-Konto“ erkennen (mail-send.php, service-requests.php, auditions.php). */
export const isGoogleSendingError = (msg) => /GOOGLE_NOT_CONNECTED|Google access expired/i.test(String(msg || ''));

/** Zu Google weiterleiten (kommt mit ?gmail=connected zurück). */
function connectGoogleSending() {
    location.href = '/api/google-signin.php?action=connect';
}

/**
 * true, wenn gesendet werden darf; sonst kleines Fenster mit „Connect Google“ und false.
 * @param {string} [reason] eigener Text (z. B. nach abgelaufener Verbindung)
 */
export function ensureGoogleSending(reason = '') {
    if (!reason && isGoogleSendingConnected()) return true;
    const gm = authService.getUser()?.gmail || {};
    const text = reason
        || (gm.error ? 'Your Google connection has expired.' : 'Emails you write in the app are sent from your own Google account.');
    document.getElementById('gsendPrompt')?.remove();
    const ov = document.createElement('div');
    ov.id = 'gsendPrompt';
    ov.style.cssText = 'position:fixed;inset:0;z-index:2147483640;background:rgba(15,23,42,.45);display:flex;align-items:center;justify-content:center;padding:16px';
    ov.innerHTML = `<div role="dialog" aria-modal="true" style="background:var(--card-bg,#fff);color:var(--color-text,#1f2937);border-radius:12px;max-width:420px;width:100%;padding:22px 22px 18px;box-shadow:0 20px 50px rgba(0,0,0,.3);font:14px/1.5 system-ui,sans-serif">
        <h3 style="margin:0 0 8px;font-size:1.05rem">✉ Connect your Google account</h3>
        <p style="margin:0 0 6px">${escapeHtml(text)}</p>
        <p style="margin:0 0 16px;color:#64748b;font-size:13px">Connect it once — your emails then go out from your address and appear in your Gmail “Sent” folder.</p>
        <div style="display:flex;gap:8px;justify-content:flex-end">
            <button type="button" class="btn btn-secondary" data-x>Cancel</button>
            <button type="button" class="btn btn-primary" data-go>Connect Google</button>
        </div></div>`;
    document.body.appendChild(ov);
    const close = () => { ov.remove(); document.removeEventListener('keydown', onKey, true); };
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
    document.addEventListener('keydown', onKey, true);
    ov.addEventListener('click', (e) => { if (e.target === ov || e.target.closest('[data-x]')) close(); });
    ov.querySelector('[data-go]').onclick = connectGoogleSending;
    return false;
}
