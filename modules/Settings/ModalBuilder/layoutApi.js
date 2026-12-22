/**
 * /modules/Settings/ModalBuilder/layoutApi.js
 * Gemeinsamer Zugriff auf /api/modal-layouts.php für Listen-Seite und Builder.
 *
 * Jede Funktion wirft bei Fehlern einen Error mit der echten Server-Meldung
 * (err.message), dem HTTP-Status (err.status) und ggf. dem Server-Code (err.code,
 * z. B. 'LAYOUT_EXISTS'). err.userFacing = true → Settings.showModal zeigt die Meldung an.
 * Den CSRF-Header für POST/DELETE hängt der fetch-interceptor automatisch an.
 */

const API = '/api/modal-layouts.php';

async function toError(res, fallback) {
    const body = await res.json().catch(() => ({}));
    let message = body.error || body.message || '';
    if (!message) {
        if (res.status === 401) message = 'Session expired. Please log in again.';
        else if (res.status === 403) message = 'Not allowed';
        else if (res.status === 404) message = 'Layout not found';
        else if (res.status === 429) message = 'Too many requests. Please wait a moment.';
        else message = `${fallback} (HTTP ${res.status})`;
    }
    const err = new Error(message);
    err.status = res.status;
    err.code = body.code || null;
    err.userFacing = true;
    return err;
}

/** Alle Layouts (Kurzinfo: name, modalTitle, mode, fieldCount, modified …) */
export async function listLayouts() {
    const res = await fetch(`${API}?list=true`);
    if (!res.ok) throw await toError(res, 'Could not load layouts');
    const data = await res.json();
    return Array.isArray(data) ? data : [];
}

/** Ein vollständiges Layout laden */
export async function fetchLayout(name) {
    const res = await fetch(`${API}?name=${encodeURIComponent(name)}`);
    if (!res.ok) throw await toError(res, 'Could not load layout');
    return res.json();
}

/**
 * Layout speichern.
 * @param {boolean} [opts.create] - true → Server verweigert mit 409 LAYOUT_EXISTS statt zu überschreiben
 */
export async function saveLayout(name, layout, { create = false } = {}) {
    const body = { name, layout };
    if (create) body.create = true;
    const res = await fetch(API, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
    });
    if (!res.ok) throw await toError(res, 'Could not save layout');
    return res.json().catch(() => ({}));
}

export async function deleteLayout(name) {
    const res = await fetch(`${API}?name=${encodeURIComponent(name)}`, { method: 'DELETE' });
    if (!res.ok) throw await toError(res, 'Could not delete layout');
    return res.json().catch(() => ({}));
}

/** Dateiname so, wie der Server ihn ablegt (sanitizeName in modal-layouts.php) */
export function toLayoutName(text) {
    return String(text || '').trim().toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '_')
        .replace(/^_+|_+$/g, '');
}
