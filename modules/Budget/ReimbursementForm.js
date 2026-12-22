/**
 * /modules/Budget/ReimbursementForm.js
 *
 * PDF-Generator fuer das Reimbursement-Request-Formular.
 * Seit 30.09.2026 nur noch für ALTE, vor dem 29.09.2026 eingereichte Reimbursements (Historie in
 * modules/Settings/CheckRequests/CheckRequests.js); neue Anträge nutzen das Check-Request-Formular.
 * Früher von ReimbursementDrafts.js beim Finalize verwendet (das eigentliche
 * Formular-PDF wird hier gebaut, danach werden in ReimbursementDrafts die
 * Belege via pdf-lib drangehaengt).
 *
 * Aufbau seit 22.09.2026 wie die Word-Datei der Vorgaengerin in OLQA:
 * „Reimbursements – <Name>", darunter der Zeitraum, dann je KONTONUMMER ein Block
 * (z. B. „6420 – Continuing Ed") mit Betrag und Beschreibung, am Ende die Summe.
 * Die Kontonummer kommt von der Budget-Unterkategorie der Position
 * (BudgetSubCategory.AccountNumber, gepflegte Liste in AccountCodes).
 *
 * Empfaenger ist die angemeldete Person mit IHRER Anschrift — nicht die Kirchenadresse
 * und nicht der in der Konfiguration hinterlegte Musikdirektor.
 */

import { escapeHtml, formatUsPhone } from '/src/core/utils.js';
import { formatDay, parishToday } from '/src/core/parish-time.js';
import { configService } from '/src/core/config-service.js';
import { authService } from '/src/core/auth-service.js';
import { loadFullUser } from '/modale/UserEditForm.js';
import { loadScriptOnce, CDN } from './budget-shared.js';

const HTML2CANVAS_URL = 'https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js';

async function getFormConfig() {
    const me = authService.getUser() || {};
    let name = [me.vorname, me.nachname].filter(Boolean).join(' ').trim();
    let address = (me.address || '').trim();
    let phone = (me.phone || me.Phone || '').trim();
    // Anschrift/Telefon stehen nicht in der Session → einmal frisch aus dem Benutzer holen.
    if (me.id && (!address || !phone || !name)) {
        try {
            const full = await loadFullUser(me.id);
            if (full) {
                name = name || [full.Vorname, full.Nachname].filter(Boolean).join(' ').trim();
                address = address || (full.Address || '').trim();
                phone = phone || (full.Phone || '').trim();
            }
        } catch (_) { /* Formular bleibt nutzbar, die Felder sind dann leer */ }
    }
    return {
        churchName: configService.get('church_full_name', configService.get('church_name', '')),
        churchAddress: configService.get('church_address', ''),
        ministryName: 'Music Ministry',
        userName: name,
        userAddress: address,
        userPhone: phone ? formatUsPhone(phone) : '',
    };
}

const money = (n) => `$${(Number(n) || 0).toFixed(2)}`;

/** Positionen nach Kontonummer buendeln; ohne Nummer kommt die Unterkategorie als Ueberschrift. */
function groupByAccount(items) {
    const groups = new Map();
    for (const it of items) {
        const code = (it.account || '').trim();
        const label = (it.accountLabel || '').trim();
        const key = code || label || 'Other';
        if (!groups.has(key)) groups.set(key, { code, label, rows: [], total: 0 });
        const g = groups.get(key);
        // Beschreibung: Notiz, sonst Händler — genau das stand in der Word-Datei rechts neben dem Betrag.
        const text = [it.note, it.vendor].map(x => String(x || '').trim()).filter(Boolean);
        g.rows.push({ amount: Number(it.amount) || 0, text: text[0] || '', extra: text[1] || '', date: it.date });
        g.total += Number(it.amount) || 0;
    }
    return [...groups.values()].sort((a, b) => String(a.code || a.label).localeCompare(String(b.code || b.label)));
}

/** Zeitraum aus den Positionen („December 12, 2019 - March 16, 2020"). */
function periodLabel(items) {
    const dates = items.map(i => i.date).filter(Boolean).sort();
    if (!dates.length) return '';
    const fmt = (d) => formatDay(d, { year: 'numeric', month: 'long', day: 'numeric' });
    return dates[0] === dates[dates.length - 1] ? fmt(dates[0]) : `${fmt(dates[0])} – ${fmt(dates[dates.length - 1])}`;
}

/**
 * Erzeugt das Reimbursement-Form-PDF und liefert es als Uint8Array zurueck.
 * items: { date, vendor, amount, note?, account?, accountLabel? }
 */
export async function buildReimbursementPdfBytes(items) {
    await Promise.all([loadScriptOnce(CDN.jspdf), loadScriptOnce(HTML2CANVAS_URL)]);
    if (!window.jspdf?.jsPDF || !window.html2canvas) throw new Error('PDF libraries could not be loaded');

    const totalAmount = items.reduce((sum, item) => sum + (Number(item.amount) || 0), 0);
    const formHTML = buildPDFHTML(items, totalAmount, await getFormConfig());

    const container = document.createElement('div');
    container.style.cssText = 'position: absolute; left: -9999px; top: 0;';   // ausserhalb des Sichtbereichs rendern
    container.innerHTML = formHTML;
    document.body.appendChild(container);

    try {
        const formElement = container.querySelector('#printable-form');
        const canvas = await window.html2canvas(formElement, {
            scale: 3,
            logging: false,
            useCORS: true,
        });

        const imgData = canvas.toDataURL('image/png');
        const pdf = new window.jspdf.jsPDF('p', 'in', 'letter');
        const pageWidth = pdf.internal.pageSize.getWidth();
        const pageHeight = pdf.internal.pageSize.getHeight();
        pdf.addImage(imgData, 'PNG', 0, 0, pageWidth, pageHeight);

        return new Uint8Array(pdf.output('arraybuffer'));
    } finally {
        container.remove();
    }
}

function buildPDFHTML(items, totalAmount, CONFIG) {
    const today = formatDay(parishToday(), 'long');
    const groups = groupByAccount(items);

    const blocks = groups.map(g => {
        const heading = [g.code, g.label].filter(Boolean).join(' – ') || 'Other';
        const rows = g.rows.map(r => `
            <div class="line">
                <div class="line-amount">${money(r.amount)}</div>
                <div class="line-text">${escapeHtml(r.text)}${r.extra ? ` <span class="muted">(${escapeHtml(r.extra)})</span>` : ''}</div>
            </div>`).join('');
        return `
            <div class="account-block">
                <div class="account-head">${escapeHtml(heading)}</div>
                ${rows}
                ${g.rows.length > 1 ? `<div class="line subtotal"><div class="line-amount">${money(g.total)}</div><div class="line-text muted">Subtotal</div></div>` : ''}
            </div>`;
    }).join('');

    return `
        <div id="printable-form">
            <style>
                #printable-form {
                    font-family: Arial, sans-serif;
                    width: 8.5in;
                    height: 11in;
                    padding: 0.75in;
                    box-sizing: border-box;
                    background: #fff;
                    color: #000;
                }
                #printable-form .header { text-align: center; margin-bottom: 22px; }
                #printable-form .header h1 { font-size: 20px; margin: 0; }
                #printable-form .header .church-address { font-size: 12px; color: #444; margin-top: 2px; }
                #printable-form .header h2 { font-size: 16px; margin: 10px 0 2px; font-weight: bold; }
                #printable-form .header .period { font-size: 13px; color: #444; }
                #printable-form .meta { font-size: 12px; color: #333; margin-bottom: 18px; line-height: 1.5; }
                #printable-form .meta .label { display: inline-block; width: 110px; color: #666; }
                #printable-form .account-block { margin-bottom: 16px; page-break-inside: avoid; }
                #printable-form .account-head {
                    font-weight: bold; font-size: 14px; border-bottom: 1px solid #000;
                    padding-bottom: 3px; margin-bottom: 6px;
                }
                #printable-form .line { display: flex; align-items: baseline; font-size: 13px; padding: 2px 0; }
                #printable-form .line-amount { width: 1.2in; font-weight: bold; }
                #printable-form .line-text { flex: 1; }
                #printable-form .line.subtotal { border-top: 1px dotted #999; margin-top: 4px; padding-top: 4px; }
                #printable-form .muted { color: #666; font-weight: normal; }
                #printable-form .total {
                    display: flex; align-items: baseline; margin-top: 26px; padding-top: 10px;
                    border-top: 2px solid #000; font-size: 15px; font-weight: bold;
                }
                #printable-form .total .label { flex: 1; }
                #printable-form .footer { margin-top: 44px; font-size: 12px; color: #333; }
                #printable-form .footer .sig { margin-top: 26px; border-top: 1px solid #000; width: 3in; padding-top: 4px; }
            </style>

            <div class="header">
                <h1>${escapeHtml(CONFIG.churchName)}</h1>
                ${CONFIG.churchAddress ? `<div class="church-address">${escapeHtml(CONFIG.churchAddress)}</div>` : ''}
                <h2>Reimbursements – ${escapeHtml(CONFIG.userName)}</h2>
                <div class="period">${escapeHtml(periodLabel(items))}</div>
            </div>

            <div class="meta">
                <div><span class="label">Ministry:</span> ${escapeHtml(CONFIG.ministryName)}</div>
                <div><span class="label">Payable to:</span> ${escapeHtml(CONFIG.userName)}</div>
                ${CONFIG.userAddress ? `<div><span class="label">Address:</span> ${escapeHtml(CONFIG.userAddress)}</div>` : ''}
                ${CONFIG.userPhone ? `<div><span class="label">Phone:</span> ${escapeHtml(CONFIG.userPhone)}</div>` : ''}
            </div>

            ${blocks}

            <div class="total">
                <span class="label">TOTAL</span>
                <span>${money(totalAmount)}</span>
            </div>

            <div class="footer">
                <div><span class="label">Submitted:</span> ${escapeHtml(today)}</div>
                <div class="sig">${escapeHtml(CONFIG.userName)}</div>
            </div>
        </div>
    `;
}
