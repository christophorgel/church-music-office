/**
 * /src/core/choir-schedule-mail.js
 *
 * Eine Implementierung fuer „Email Schedule" (Chorplan als PDF an die Mitglieder
 * eines Chores). Vorher lag die Logik doppelt: einmal in Services (ohne Dialog,
 * Zeitraum = heute bis Ende der Verfuegbarkeitsplanung) und einmal im
 * Chor-Bereich (mit eigenem Datumsdialog). Gueltig ist die Services-Variante;
 * beide Module rufen jetzt hier herein.
 */

import { configService } from './config-service.js';
import { generatePDFBlob } from '/modules/Services/ChoirScheduleExporter.js';
import { showEmailModal } from '/modale/Email.js';
import { resolveTemplateId } from '/modale/ServiceMailHelper.js';
import { parseDay, parishToday, parishMonth, monthsFrom, lastDayOfMonth, formatMonth, formatDayRange } from './parish-time.js';

function replacePlaceholders(template, replacements) {
    let result = template;
    for (const [placeholder, value] of Object.entries(replacements)) {
        result = result.replace(new RegExp(placeholder.replace(/[{}]/g, '\\$&'), 'g'), value);
    }
    return result;
}

function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onloadend = () => resolve(reader.result.split(',')[1]);
        reader.onerror = reject;
        reader.readAsDataURL(blob);
    });
}

/**
 * Letzter Tag des Zeitraums: AppConfig `availability_end`, sonst Ende des laufenden Monats
 * der Pfarrei.
 * @returns {string} 'YYYY-MM-DD'
 */
export function scheduleEndDay() {
    return parseDay(configService.get('availability_end') || null) ?? lastDayOfMonth(parishMonth());
}

/* Aussehen + Geometrie kommen zentral aus styles/components.css
   (dialog.modal-active + dialog.email-draft-dialog) — gilt in Services UND im
   Chor-Bereich, ohne modul-eigene Kopie. */

/**
 * Monatsliste „bis Ende von …" — rollende 12 Monate ab dem laufenden Monat der Pfarrei, jeder
 * mit Jahreszahl (gleiche Liste wie im PDF-Export, ChoirScheduleExporter).
 * @param {string} [presetDay] Tag, dessen Monat vorausgewaehlt wird (Default: scheduleEndDay())
 * @returns {Array<{value:string,label:string,selected:boolean}>} value = 'YYYY-MM'
 */
function buildMonthOptions(presetDay = scheduleEndDay()) {
    const presetKey = String(presetDay).slice(0, 7);
    const opts = monthsFrom(parishMonth(), 12).map(value => ({ value, label: formatMonth(value), selected: value === presetKey }));
    // Liegt der Vorgabemonat ausserhalb der 12 Monate, den ersten nehmen
    if (!opts.some(o => o.selected)) opts[0].selected = true;
    return opts;
}

/** 'YYYY-MM' → letzter Tag dieses Monats ('YYYY-MM-DD'). */
function endDayFromMonthValue(value) {
    return /^\d{4}-(0[1-9]|1[0-2])$/.test(String(value || '')) ? lastDayOfMonth(value) : scheduleEndDay();
}

/**
 * Kleiner Dialog nur fuer „bis Ende von …" (Chor-Bereich: der Chor steht dort schon fest).
 * @returns {Promise<string|null>} letzter Tag 'YYYY-MM-DD', null = abgebrochen
 */
export function pickScheduleEndDay({ title = '📧 Email Schedule', hint = 'The schedule starts today. Select the end month.' } = {}) {
    return new Promise((resolve) => {
        let dlg = document.querySelector('#scheduleEndMonthDialog');
        if (!dlg) {
            dlg = document.createElement('dialog');
            dlg.id = 'scheduleEndMonthDialog';
            dlg.className = 'email-draft-dialog';
            document.body.appendChild(dlg);
        }
        const opts = buildMonthOptions();
        dlg.innerHTML = `
            <div class="email-modal-content" style="width: 400px;">
                <div class="email-modal-header">
                    <h2>${title}</h2>
                    <button type="button" class="email-close-btn" data-action="close">&times;</button>
                </div>
                <div class="email-modal-body">
                    <p style="margin-bottom: 1rem; font-size: 0.9rem; color: #9ca3af;">${hint}</p>
                    <div class="email-form-group">
                        <label for="schedEndMonth">SEND UNTIL END OF:</label>
                        <select id="schedEndMonth" class="email-form-control">
                            ${opts.map(o => `<option value="${o.value}"${o.selected ? ' selected' : ''}>${o.label}</option>`).join('')}
                        </select>
                    </div>
                </div>
                <div class="email-modal-footer">
                    <button type="button" class="email-btn email-btn-cancel" data-action="close">Cancel</button>
                    <button type="button" id="schedEndGo" class="email-btn email-btn-primary">Continue</button>
                </div>
            </div>`;

        let done = false;
        const finish = (val) => { if (done) return; done = true; dlg.close(); resolve(val); };
        dlg.querySelectorAll('[data-action="close"]').forEach(b => { b.onclick = () => finish(null); });
        dlg.querySelector('#schedEndGo').onclick = () => finish(endDayFromMonthValue(dlg.querySelector('#schedEndMonth').value));
        dlg.addEventListener('cancel', () => finish(null), { once: true });
        dlg.showModal();
    });
}

/**
 * Chorplan als PDF erzeugen, hochladen und das Mail-Modal oeffnen.
 *
 * @param {object} o
 * @param {string} o.choirName      Name des Chores (fuer Betreff, Text, Dateiname)
 * @param {Array}  o.recipients     [{ name, email }]
 * @param {Array}  o.services       Dienste im Format des ChoirScheduleExporter
 * @param {object} o.choirMap       { [choirId]: { name, frequency, color, rehearsalDay, rehearsalTime } }
 * @param {string} [o.endDay]       Letzter Tag 'YYYY-MM-DD' (Default: scheduleEndDay())
 * @param {string} [o.userName]     Absendername fuer {userName}
 * @param {string} [o.webhookUrl]   Status-Webhook fuer das Mail-Modal
 */
export async function sendChoirScheduleMail({ choirName, recipients, services, choirMap, endDay, userName, webhookUrl }) {
    if (!recipients?.length) throw new Error(`No email addresses found for ${choirName}`);

    // Ab heute in der Pfarrei bis zum letzten Tag
    const startDay = parishToday();
    const end = endDay || scheduleEndDay();

    const pdfBlob = await generatePDFBlob(startDay, end, services, choirMap);

    const pdfFileName = `Choir_Schedule_${String(choirName).replace(/\s+/g, '_')}.pdf`;
    const pdfBase64 = await blobToBase64(pdfBlob);
    const uploadResp = await fetch('/api/temp-pdf.php', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ pdfData: pdfBase64, fileName: pdfFileName })
    });
    if (!uploadResp.ok) throw new Error(`PDF upload failed: ${uploadResp.status}`);
    const { url: pdfUrl } = await uploadResp.json();

    const dateRangeStr = formatDayRange(startDay, end);
    const sender = userName || configService.get('music_director_name', 'Music Director');
    const replacements = { '{dateRange}': dateRangeStr, '{choirName}': choirName, '{userName}': sender };

    const templateId = resolveTemplateId('choir_schedule', 'choir_schedule');
    const subject = replacePlaceholders(
        configService.get(`email_${templateId}_subject`, 'Choir Schedule - {choirName} ({dateRange})'),
        replacements);
    const htmlBody = replacePlaceholders(
        configService.get(`email_${templateId}_body`,
            'Dear {choirName} members,<br><br>Please find attached the choir schedule for <strong>{dateRange}</strong>.<br><br>Best regards,<br>{userName}'),
        replacements);

    await showEmailModal({
        subject,
        recipients,
        bodyText: htmlBody,
        webhookUrl,
        customData: { StatusHook: 'schedule_email', pdfUrl, dienstName: pdfFileName.replace(/\.pdf$/, '') }
    });
}
