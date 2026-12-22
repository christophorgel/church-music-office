/**
 * /modules/Budget/CheckRequest.js — OLQA-Check-Request-Formular (Bausteine).
 * Seit 29.09.2026 gibt es kein eigenes Check-Request-Fenster mehr: Reimbursement und Check Request
 * sind zusammengeführt (modules/Settings/CheckRequests — eigener Menüpunkt für alle Benutzer; am Ende das
 * Check-Request-Formular mit den Belegen dahinter). Hier liegen nur noch die gemeinsamen Teile:
 * Adress-Helfer und das Formular-PDF (drawCheckRequestPage, auch für das Sammel-PDF aus Timesheets).
 * Empfänger sind seit 30.09.2026 Personen aus der Benutzerliste (CheckRequests.js), keine CheckPayees mehr.
 * Hinweis: St. Ignatius hat eine eigene, ältere Version dieser Datei — nicht blind kopieren.
 */

import { formatMoney } from '/src/core/utils.js';
import { configService } from '/src/core/config-service.js';
import { authService } from '/src/core/auth-service.js';
import { roundMoney } from './budget-shared.js';
import { addDays } from '/src/core/parish-time.js';

export const OFFICE_ROWS = 4;            // wie im Formular (Timesheets)
// Check Requests der Benutzer (modules/Settings/CheckRequests): ohne „Send check to" → Platz für 8
// Positionen, je Position eine Zeile (api/check-request-lib.php → CR_MAX_ITEMS). 8 statt 9, damit
// „Total Amount" nicht zu nah am Seitenrand steht (Wunsch des Nutzers 30.09.2026).
export const CR_ITEM_ROWS = 8;
// Check Requests der Benutzer: abholen oder schicken (steht im Formular rechts neben Name/Adresse)
export const CR_DELIVERY = { mail: 'Mail to address', pickup: 'Pick up at office' };
export const APPROVAL_LIMIT = 2000;      // darüber: Director of Finance und/oder Pastor
const DELIVERY = {
    mail_above: 'Mail to above address',
    mail_below: 'Mail to address below',
    pickup: 'Pick up at the office',
};

// ============================================================
// HELFER
// ============================================================
/** „1/3/26" wie im OLQA-Formular. */
export function shortDate(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
    return m ? `${+m[2]}/${+m[3]}/${m[1].slice(2)}` : '';
}
export function addDaysISO(iso, n) {
    return addDays(String(iso).slice(0, 10), n);
}
/** „Straße, City, ST 12345" → Teile; sonst alles als Straße. */
export function splitAddress(str) {
    const s = String(str || '').trim();
    const m = /^(.*?),\s*([^,]+?),\s*([A-Za-z]{2})\.?\s+(\d{5}(?:-\d{4})?)\s*$/.exec(s);
    return m ? { street: m[1].trim(), city: m[2].trim(), state: m[3].toUpperCase(), zip: m[4] } : { street: s, city: '', state: '', zip: '' };
}
// ============================================================
// PDF — Nachbau des OLQA-Formulars (Letter, Tabellen mit Rahmen)
// ============================================================
async function logoDataUrl() {
    const src = document.querySelector('.brand-logo-img')?.getAttribute('src');
    if (!src) return null;
    try {
        const blob = await (await fetch(src, { credentials: 'same-origin' })).blob();
        const url = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(blob); });
        return { url, type: blob.type.includes('png') ? 'PNG' : 'JPEG' };
    } catch { return null; }
}

/**
 * Formular auf die aktuelle Seite von `pdf` zeichnen (auch für das Sammel-PDF aus Timesheets).
 * Optional d.supervisorApproval = { image: PNG-data-URL, date: 'YYYY-MM-DD' } → digitale Unterschrift.
 * Optional d.compact = true → ohne „Send check to", dafür CR_ITEM_ROWS Zeilen unter „Office use only".
 * Optional d.checkDelivery ('mail' | 'pickup') → „Delivery:" in den freien Feldern neben Name/Adresse.
 */
export async function drawCheckRequestPage(pdf, d) {
    const W = pdf.internal.pageSize.getWidth();
    const L = 36, R = W - 36, FULL = R - L;
    const LINE = [200, 200, 200];
    let y = 30;

    const logo = await logoDataUrl();
    if (logo) { pdf.addImage(logo.url, logo.type, W / 2 - 34, y, 68, 68); y += 76; }
    else { pdf.setFont('helvetica', 'bold'); pdf.setFontSize(14); pdf.text(configService.get('church_full_name', ''), W / 2, y + 14, { align: 'center' }); y += 30; }

    // Zelle: Rahmen + Text (fett optional), vertikal mittig
    const cell = (x, yy, w, h, text = '', { bold = false, size = 10, align = 'left' } = {}) => {
        pdf.setDrawColor(...LINE); pdf.setLineWidth(0.6); pdf.rect(x, yy, w, h);
        if (text === '' || text == null) return;
        pdf.setFont('helvetica', bold ? 'bold' : 'normal'); pdf.setFontSize(size);
        const lines = pdf.splitTextToSize(String(text), w - 10);
        const lh = size * 1.2;
        const ty = yy + h / 2 - ((lines.length - 1) * lh) / 2 + size * 0.35;
        pdf.text(lines, align === 'right' ? x + w - 5 : x + 5, ty, { align });
    };
    const rule = () => { pdf.setDrawColor(0); pdf.setLineWidth(1.2); pdf.line(L, y, R, y); };
    const heading = (t) => {
        pdf.setFont('helvetica', 'bold'); pdf.setFontSize(10); pdf.text(t, L, y);
        pdf.setLineWidth(0.8); pdf.setDrawColor(0); pdf.line(L, y + 1.5, L + pdf.getTextWidth(t), y + 1.5);
        y += 6;
    };
    const RH = 25;

    // Kopfzeile
    cell(L, y, FULL - 190, RH, 'CHECK REQUEST', { bold: true, size: 11 });
    cell(R - 190, y, 50, RH, 'Date:', { bold: true });
    cell(R - 140, y, 140, RH, shortDate(d.date), { bold: true });
    y += RH + 8; rule(); y += 6;

    // Hinweis
    const info = 'Please attach all original receipts/back-up documentation to the back of this form. Payments will not be made without the proper documentation and authorization. Please allow turnaround time for your request.\n'
        + 'All check requests MUST be approved by your supervisor (see below) prior to submitting. Check requests above $2,000 require Director of Finance and/or Pastor approval prior to submitting.';
    pdf.setFont('helvetica', 'normal'); pdf.setFontSize(9.5);
    const infoLines = pdf.splitTextToSize(info, FULL - 12);
    const infoH = infoLines.length * 11.5 + 12;
    pdf.setDrawColor(...LINE); pdf.rect(L, y, FULL, infoH);
    pdf.text(infoLines, L + 6, y + 14);
    y += infoH + 14;

    // Anfragende Person
    cell(L, y, 140, RH, 'Person Requesting:', { bold: true });
    cell(L + 140, y, 250, RH, d.requester);
    cell(L + 390, y, 100, RH, 'Date:', { bold: true });
    cell(L + 490, y, FULL - 490, RH, shortDate(d.date));
    y += RH + 8; rule(); y += 16;

    // Check payable to
    heading('CHECK PAYABLE TO:');
    const c1 = 140;
    const dlv = CR_DELIVERY[d.checkDelivery] || '';
    cell(L, y, c1, RH, 'Name:', { bold: true }); cell(L + c1, y, 200, RH, d.payee.name); cell(L + c1 + 200, y, FULL - c1 - 200, RH, dlv ? 'Delivery:' : '', { bold: true }); y += RH;
    cell(L, y, c1, RH, 'Address:', { bold: true }); cell(L + c1, y, 200, RH, d.payee.street); cell(L + c1 + 200, y, FULL - c1 - 200, RH, dlv, { bold: d.checkDelivery === 'pickup' }); y += RH;
    cell(L, y, c1, RH, 'City:', { bold: true }); cell(L + c1, y, 200, RH, d.payee.city);
    cell(L + 340, y, 55, RH, 'State:', { bold: true }); cell(L + 395, y, 45, RH, d.payee.state);
    cell(L + 440, y, 40, RH, 'Zip:', { bold: true }); cell(L + 480, y, FULL - 480, RH, d.payee.zip); y += RH;
    const total = roundMoney(d.lines.reduce((s, l) => s + l.amount, 0));
    cell(L, y, c1, RH, 'Date Needed:', { bold: true }); cell(L + c1, y, 200, RH, shortDate(d.needed));
    cell(L + 340, y, 55, RH, 'Amount:', { bold: true }); cell(L + 395, y, FULL - 395, RH, formatMoney(total)); y += RH;
    pdf.setFont('helvetica', 'normal'); pdf.setFontSize(10);
    const reasonH = Math.max(RH, pdf.splitTextToSize(d.reason, FULL - c1 - 10).length * 12 + 12);
    cell(L, y, c1, reasonH, 'Reason for Payment', { bold: true }); cell(L + c1, y, FULL - c1, reasonH, d.reason); y += reasonH + 16;

    // Send check to (entfällt bei den Check Requests der Benutzer)
    if (!d.compact) {
    heading('SEND CHECK TO (if different from above):');
    const s = d.sendTo || {};
    cell(L, y, 150, RH, 'Delivery Method:', { bold: true }); cell(L + 150, y, FULL - 150, RH, DELIVERY[d.delivery] || ''); y += RH;
    cell(L, y, 150, RH, 'Name:', { bold: true }); cell(L + 150, y, FULL - 150, RH, s.name || ''); y += RH;
    cell(L, y, 150, RH, 'Address:', { bold: true }); cell(L + 150, y, FULL - 150, RH, s.street || ''); y += RH;
    cell(L, y, 150, RH, 'City:', { bold: true }); cell(L + 150, y, 250, RH, s.city || '');
    cell(L + 400, y, 50, RH, 'State:', { bold: true }); cell(L + 450, y, 30, RH, s.state || '');
    cell(L + 480, y, 30, RH, 'Zip:', { bold: true }); cell(L + 510, y, FULL - 510, RH, s.zip || ''); y += RH + 8;
    rule(); y += 6;
    } else {
        y -= 10; rule(); y += 6;
    }

    // Freigaben (leer, werden von Hand unterschrieben — außer der digitalen Supervisor-Unterschrift)
    for (const label of ['Supervisor Approval:', 'Director of Finance Approval:', 'Pastor Approval:']) {
        const sig = label.startsWith('Supervisor') ? d.supervisorApproval : null;
        cell(L, y, 170, RH, label, { bold: true }); cell(L + 170, y, 260, RH); cell(L + 430, y, 45, RH, 'Date:', { bold: true });
        cell(L + 475, y, FULL - 475, RH, sig?.date ? shortDate(sig.date) : '');
        if (sig?.image) {
            try {
                const p = pdf.getImageProperties(sig.image);
                const h = RH - 4, w = Math.min(250, (p.width / p.height) * h);
                pdf.addImage(sig.image, 'PNG', L + 175, y + 2, w, h);
            } catch { /* Bild defekt → Feld bleibt leer */ }
        }
        y += RH;
    }
    y += 8; rule(); y += 16;

    // Office use only
    heading('OFFICE USE ONLY:');
    const cols = [90, 170, 70, FULL - 330];
    const xs = [L, L + cols[0], L + cols[0] + cols[1], L + cols[0] + cols[1] + cols[2]];
    ['ACCT #', 'CLASS CODE', 'AMOUNT', 'NOTES'].forEach((h, i) => cell(xs[i], y, cols[i], RH, h, { bold: true }));
    y += RH;
    const rows = Math.max(d.compact ? CR_ITEM_ROWS : OFFICE_ROWS, d.lines.length);
    for (let i = 0; i < rows; i++) {
        const l = d.lines[i];
        cell(xs[0], y, cols[0], RH, l?.acct || '');
        cell(xs[1], y, cols[1], RH, l?.cls || '');
        cell(xs[2], y, cols[2], RH, l ? formatMoney(l.amount) : '');
        cell(xs[3], y, cols[3], RH, l?.notes || '');
        y += RH;
    }
    cell(xs[0], y, cols[0], RH);
    cell(xs[1], y, cols[1], RH, 'TOTAL AMOUNT:', { bold: true, align: 'right' });
    cell(xs[2], y, cols[2], RH, formatMoney(total));
    cell(xs[3], y, cols[3], RH);
}
