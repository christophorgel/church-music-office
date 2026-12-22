/**
 * /src/core/email-signature.js — Persönliche E-Mail-Signatur (seit 30.09.2026).
 * Jeder Benutzer pflegt sie im Dashboard unter „Edit Profile“ (Text und eingefügte Bilder, z. B. ein Logo).
 * Gespeichert als bereinigtes HTML je Benutzer in UserPrefs ('email.signature', api/user-prefs.php);
 * eingefügte Bilder werden beim Speichern hochgeladen (api/signature-image.php), damit sie auch bei den
 * Empfängern erscheinen.
 *  - Email-Fenster (modale/Email.js): Signatur steht sichtbar und änderbar am Ende des Textes.
 *  - Klartext-Mails (Auditions, Mail an Payroll): Vorschau unter dem Text, der Server hängt sie beim
 *    Senden an (api/email-signature-lib.php).
 */
import { logger } from '/src/core/logger.js';
import { notify } from '/src/core/notifications.js';

const KEY = 'email.signature';
let cache;   // undefined = noch nicht geladen

// Outlook-Signaturen bestehen oft aus Tabellen mit Schrift-/Farbangaben — die bleiben erhalten
const ALLOWED = new Set(['DIV', 'P', 'BR', 'SPAN', 'B', 'STRONG', 'I', 'EM', 'U', 'A', 'IMG', 'TABLE', 'TBODY', 'TR', 'TD', 'HR']);
const STYLE_PROPS = new Set(['color', 'font-family', 'font-size', 'font-weight', 'font-style', 'text-decoration', 'line-height',
    'text-align', 'vertical-align', 'padding', 'padding-left', 'padding-right', 'padding-top', 'padding-bottom', 'margin', 'margin-top', 'margin-bottom', 'width', 'height',
    'border-left', 'border-right', 'border-top', 'border-bottom']);

/** Nur harmlose Style-Angaben (keine url(), expression, Positionierung). */
function cleanStyle(style) {
    return String(style || '').split(';').map(d => d.trim()).filter(Boolean).map(d => {
        const i = d.indexOf(':');
        if (i < 1) return '';
        const k = d.slice(0, i).trim().toLowerCase();
        const v = d.slice(i + 1).trim();
        if (!STYLE_PROPS.has(k) || /url\s*\(|expression|javascript:|[<>]/i.test(v) || v.length > 120) return '';
        return `${k}:${v}`;
    }).filter(Boolean).join(';');
}
const DROP = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'FORM', 'SVG', 'MATH', 'TEMPLATE', 'META', 'LINK']);

/**
 * Nur einfache Formatierung, Links und Bilder. allowData = eingefügte Bilder (data:) behalten —
 * nur im Editor vor dem Hochladen, nie in gespeicherten Signaturen.
 */
function sanitizeSignature(html, { allowData = false } = {}) {
    let src = String(html || '');
    if (!src.trim()) return '';
    if (!src.includes('<')) src = src.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])).replace(/\n/g, '<br>');
    const doc = new DOMParser().parseFromString(`<div>${src}</div>`, 'text/html');
    const walk = (node) => {
        for (const c of [...node.childNodes]) {
            if (c.nodeType === 8) { c.remove(); continue; }
            if (c.nodeType !== 1) continue;
            if (DROP.has(c.tagName)) { c.remove(); continue; }
            if (!ALLOWED.has(c.tagName)) { walk(c); c.replaceWith(...c.childNodes); continue; }
            const keep = {};
            const st = cleanStyle(c.getAttribute('style'));
            if (st) keep.style = st;
            if (c.tagName === 'A' && /^(https?:|mailto:|tel:)/i.test(c.getAttribute('href') || '')) keep.href = c.getAttribute('href');
            if (c.tagName === 'IMG') {
                const s = c.getAttribute('src') || '';
                if (!(/^https:\/\//i.test(s) || (allowData && /^data:image\/(png|jpe?g|gif|webp);base64,/i.test(s)))) { c.remove(); continue; }
                keep.src = s;
                for (const d of ['width', 'height']) { const v = String(c.getAttribute(d) || '').replace(/px$/, ''); if (/^\d{1,4}$/.test(v)) keep[d] = v; }
                keep.alt = (c.getAttribute('alt') || '').slice(0, 100);
            }
            for (const a of [...c.attributes]) c.removeAttribute(a.name);
            for (const [k, v] of Object.entries(keep)) c.setAttribute(k, v);
            walk(c);
        }
    };
    const root = doc.body.firstChild;
    walk(root);
    return root.innerHTML.trim();
}

/** Signatur des angemeldeten Benutzers (bereinigtes HTML, '' wenn keine). */
export async function getSignature() {
    if (cache !== undefined) return cache;
    try {
        const r = await fetch('/api/user-prefs.php', { credentials: 'same-origin' });
        const d = r.ok ? await r.json() : {};
        cache = sanitizeSignature(typeof d?.prefs?.[KEY] === 'string' ? d.prefs[KEY] : '');
    } catch (e) { logger.warn('[signature] load failed', e); return ''; }
    return cache;
}

/** Signatur-Block für HTML-Mails / contenteditable. */
export function signatureHtml(sig) {
    return sig ? `<div class="email-signature" style="margin-top:14px">${sig}</div>` : '';
}

/**
 * Hinweis unter einem Klartext-Mailfeld: „Your signature is added when sending“ + Vorschau.
 * Liefert '' ohne Signatur.
 */
export function signaturePreviewBlock(sig) {
    if (!sig) return '';
    return `<div class="email-sig-preview" style="margin:6px 0 10px;padding:8px 10px;border:1px dashed var(--color-border);border-radius:6px;font-size:13px;">
        <div style="font-size:11px;color:var(--color-text-secondary);margin-bottom:4px;">✍ Your signature is added when sending (change it in Dashboard → Edit Profile)</div>
        <div class="email-sig-preview-body">${sig}</div></div>`;
}

function readAsDataUrl(file) {
    return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(file); });
}

function insertAtCursor(html) {
    document.execCommand('insertHTML', false, html);
}

/** Bilder aus RTF (Outlook/Word): {\pict … \pngblip|\jpegblip … <hex>} → data-URLs, in Reihenfolge. */
function rtfImages(rtf) {
    const out = [];
    if (!rtf) return out;
    for (const part of String(rtf).split(/\\pict\b/).slice(1)) {
        const at = part.search(/\\(pngblip|jpegblip)\b/);
        if (at < 0) continue;                                   // WMF/EMF-Fallbacks überspringen
        const type = /^\\pngblip/.test(part.slice(at)) ? 'png' : 'jpeg';
        let rest = part.slice(at).replace(/\{\\\*\\blipuid[^}]*\}/g, ' ');   // {\*\blipuid …} vor den Daten
        const end = rest.indexOf('}');
        if (end >= 0) rest = rest.slice(0, end);
        const hex = rest.replace(/\\[a-z]+-?\d* ?/gi, ' ').replace(/[^0-9a-f]/gi, '');
        if (hex.length < 100 || hex.length % 2) continue;
        let bin = '';
        for (let i = 0; i < hex.length; i += 2) bin += String.fromCharCode(parseInt(hex.substr(i, 2), 16));
        out.push(`data:image/${type};base64,${btoa(bin)}`);
    }
    return out;
}

/**
 * Editor im Profil-Dialog: contenteditable, nimmt Text und eingefügte Bilder an.
 * @returns {{ save: () => Promise<void> }}
 */
export async function mountSignatureEditor(host) {
    host.contentEditable = 'true';
    host.innerHTML = await getSignature();
    // Einfügen: Outlook legt das Signaturbild als lokale Datei ins HTML (für den Browser unlesbar) —
    // das Bild steckt aber zusätzlich im RTF-Teil der Zwischenablage (\pict … \pngblip/\jpegblip).
    host.onpaste = async (e) => {
        const cd = e.clipboardData;
        if (!cd) return;
        const html = cd.getData('text/html');
        const files = [...(cd.items || [])].filter(i => i.kind === 'file' && /^image\//.test(i.type)).map(i => i.getAsFile());
        if (!html && !files.length) return;   // reiner Text: Browser-Standard
        e.preventDefault();
        const rtf = cd.getData('text/rtf');
        const fileUrls = await Promise.all(files.map(readAsDataUrl));
        if (!html) { for (const u of fileUrls) insertAtCursor(`<img src="${u}" alt="">`); return; }
        const pool = [...rtfImages(rtf), ...fileUrls];
        const doc = new DOMParser().parseFromString(html, 'text/html');
        let missing = 0;
        for (const im of [...doc.querySelectorAll('img')]) {
            const src = im.getAttribute('src') || '';
            if (/^(https:|data:image\/)/i.test(src)) continue;
            const u = pool.shift();
            if (u) im.setAttribute('src', u); else { im.remove(); missing++; }
        }
        insertAtCursor(sanitizeSignature(doc.body.innerHTML, { allowData: true }));
        if (missing) notify.warning('The image could not be read from the clipboard — add it with “Add image”.');
    };
    return {
        /** Bild aus Datei einfügen (Knopf „Add image“) */
        async addImage(file) {
            if (!file || !/^image\//.test(file.type)) return;
            host.focus();
            insertAtCursor(`<img src="${await readAsDataUrl(file)}" alt="">`);
        },
        async save() {
            // Eingefügte Bilder hochladen → öffentliche Adresse, damit sie beim Empfänger erscheinen
            for (const im of host.querySelectorAll('img[src^="data:"]')) {
                const r = await fetch('/api/signature-image.php', {
                    method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ data: im.getAttribute('src') }),
                });
                const d = await r.json().catch(() => ({}));
                if (!r.ok) throw new Error(d.error || `Image upload failed (HTTP ${r.status})`);
                im.setAttribute('src', d.url);
                const w = Math.min(d.width || 0, 400);
                if (w && !im.getAttribute('width')) im.setAttribute('width', String(w));
            }
            const html = sanitizeSignature(host.innerHTML);
            const plain = html.replace(/<br\s*\/?>/gi, '').replace(/<[^>]+>/g, '').trim();
            const value = plain || /<img/i.test(html) ? html : null;
            const r = await fetch('/api/user-prefs.php', {
                method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ key: KEY, value }),
            });
            if (!r.ok) throw new Error(`HTTP ${r.status}`);
            cache = value || '';
        },
    };
}
