/**
 * /modules/Services/OverviewPrint.js — Gesamtübersicht drucken (seit 30.09.2026).
 * Knopf „🖨 Overview PDF“ in Services: fragt den Zeitraum ab und legt alle Übersichtsblätter, die auch
 * „Download All“ als Nr. 1 erzeugt, in EIN PDF (Wochenende = ein Blatt für alle Messen, Master-Messe als
 * Standard, Abweichungen rot). Zusammengefügt mit pdf-lib, sortiert nach Datum.
 */
import { notify } from '/src/core/notifications.js';
import { logger } from '/src/core/logger.js';
import { dataService } from '/src/core/data-service.js';
import { modalManager } from '/src/components/modal-manager.js';
import { attachUsDateInput } from '/src/core/us-datetime.js';
import { parishToday, addDays } from '/src/core/parish-time.js';
import { loadLayout, getLayoutNameForType } from '/src/core/ModalLayoutRenderer.js';
import { buildMusicFieldsFromLayout } from '/src/core/ModalBehaviors.js';
import { loadPdfLib } from '/src/core/archive-completion/pdf-tools.js';
import { SVC_FUNERAL, SVC_WEDDING, SVC_SCHOOL, ritualByServiceType } from '/src/core/rituals.js';

// Welche Dienste: Typ-Codes wie in Services (1 So, 2 Sa, 3 Werktag, 4 Extra, 5/6 Proben, 7 Beerdigung, 8 Hochzeit, 10 Schule)
const GROUPS = [
    { key: 'weekend', label: 'Weekend Masses', on: true, match: t => t === 1 || t === 2 },
    { key: 'other', label: 'Other Masses & services (weekday, holy days, extra, concerts)', on: true, match: t => ![1, 2, 5, 6, SVC_FUNERAL, SVC_WEDDING, SVC_SCHOOL].includes(t) },
    { key: 'rites', label: 'Weddings & funerals', on: false, match: t => !!ritualByServiceType(t) },
    { key: 'school', label: 'School Masses', on: false, match: t => t === SVC_SCHOOL },
];

const flat = (r) => (r?.fields ? { id: r.id, ...r.fields } : r);

export function openOverviewPrintDialog() {
    const back = document.createElement('div');
    back.className = 'cal-dialog-backdrop';
    back.style.cssText = 'position:fixed;inset:0;z-index:1400;display:flex;align-items:center;justify-content:center;padding:20px;';
    back.innerHTML = `
        <div class="cal-dialog" style="width:480px;max-width:100%;background:var(--color-bg-elevated,#fff);">
            <div class="cal-dialog-hd">🖨 Overview PDF</div>
            <p style="margin:-6px 0 14px;font-size:13px;color:var(--color-text-secondary);">All overview sheets (the same as sheet 1 of “Download All”) in one PDF to print. Weekends get one sheet for all Masses.</p>
            <div class="cal-field-row">
                <label class="cal-field"><span>From</span><input type="text" id="ovpFrom"></label>
                <label class="cal-field"><span>Until</span><input type="text" id="ovpUntil"></label>
            </div>
            <div class="cal-field" style="gap:6px;">
                ${GROUPS.map(g => `<label style="display:flex;gap:8px;align-items:center;color:var(--color-text);font-size:13px;cursor:pointer;">
                    <input type="checkbox" data-grp="${g.key}" ${g.on ? 'checked' : ''}> ${g.label}</label>`).join('')}
            </div>
            <p id="ovpStatus" style="min-height:18px;margin:4px 0 8px;font-size:13px;color:var(--color-text-secondary);"></p>
            <div class="cal-dialog-ft"><span></span>
                <div><button type="button" class="btn btn-secondary" id="ovpCancel">Cancel</button>
                <button type="button" class="btn btn-primary" id="ovpGo">Create PDF</button></div>
            </div>
        </div>`;
    document.body.appendChild(back);
    let busy = false;
    const close = () => { if (!busy) modalManager.close(back); };
    modalManager.open(back, { closeOnEsc: true, closeOnBackdrop: false, onClose: () => back.remove() });
    const today = parishToday();
    const fromCtrl = attachUsDateInput(back.querySelector('#ovpFrom'), { initial: today });
    const untilCtrl = attachUsDateInput(back.querySelector('#ovpUntil'), { initial: addDays(today, 27) });
    back.querySelector('#ovpCancel').onclick = close;
    back.querySelector('#ovpGo').onclick = async () => {
        const from = fromCtrl.getValue();
        const until = untilCtrl.getValue();
        const groups = GROUPS.filter(g => back.querySelector(`[data-grp="${g.key}"]`).checked);
        if (!from || !until) { notify.warning('Please enter both dates'); return; }
        if (until < from) { notify.warning('“Until” is before “From”'); return; }
        if (!groups.length) { notify.warning('Please choose at least one kind of service'); return; }
        const status = back.querySelector('#ovpStatus');
        const btn = back.querySelector('#ovpGo');
        busy = true; btn.disabled = true;
        try {
            const n = await buildOverviewPdf(from, until, groups, (msg) => { status.textContent = msg; });
            if (n) { notify.success(`Overview PDF with ${n} sheet${n === 1 ? '' : 's'} downloaded`); busy = false; close(); }
            else status.textContent = 'No services in this range.';
        } catch (e) {
            logger.error('[OverviewPrint] failed', e);
            notify.error('Could not create the PDF: ' + e.message);
            status.textContent = '';
        } finally { busy = false; btn.disabled = false; }
    };
}

/** Erzeugt und lädt das PDF herunter. Liefert die Zahl der Blätter. */
async function buildOverviewPdf(from, until, groups, progress) {
    progress('Loading services…');
    const [diensteData, worksData, benutzerData, composerData] = await Promise.all([
        dataService.load('Dienste'), dataService.load('Works'), dataService.load('Benutzer'), dataService.load('Composer'),
    ]);
    const { getWeekendServices, loadWeekendDeviations } = await import('/modale/ServiceMailHelper.js');
    const { generateServiceTitlePdf } = await import('/modale/ServiceTitlePdf.js');
    const { findLinkedMainMass } = await import('/modules/Services/linked-mass.js');

    const rows = (diensteData || []).map(flat);
    const shape = (r) => ({ id: r.id, datum: String(r.Datum || '').slice(0, 10), uhrzeit: String(r.Uhrzeit || ''),
                            typCode: Number(r.Auswahl), standalone: !!Number(r.Standalone || 0) });
    const shapes = rows.map(shape);
    const inRange = rows.filter(r => {
        const d = String(r.Datum || '').slice(0, 10);
        const t = Number(r.Auswahl);
        return d >= from && d <= until && groups.some(g => g.match(t));
    }).sort((a, b) => (String(a.Datum) + (a.Uhrzeit || '')).localeCompare(String(b.Datum) + (b.Uhrzeit || '')));

    // Verbundene Messen (Wochenende, Aschermittwoch …) nur einmal — über ihre Hauptmesse
    const seen = new Set();
    const jobs = [];
    for (const r of inRange) {
        const main = findLinkedMainMass(shape(r), shapes);
        const key = String(main?.id ?? r.id);
        if (seen.has(key)) continue;
        seen.add(key);
        jobs.push(r);
    }
    if (!jobs.length) return 0;

    const layouts = new Map();
    const fieldsFor = async (typ) => {
        const name = getLayoutNameForType(typ) || 'mass';
        if (!layouts.has(name)) layouts.set(name, { name, fields: buildMusicFieldsFromLayout(await loadLayout(name)) });
        return layouts.get(name);
    };

    await loadPdfLib();
    const out = await window.PDFLib.PDFDocument.create();
    let sheets = 0;
    for (const [i, r] of jobs.entries()) {
        progress(`Sheet ${i + 1} of ${jobs.length}…`);
        const record = diensteData.find(x => String(x.id ?? x.fields?.id) === String(r.id)) || r;
        try {
            const lay = await fieldsFor(Number(r.Auswahl));
            // wie Download All: Messe am OLQA-Wochenende = ein Blatt für alle, Abweichungen rot
            const wk = lay.name === 'mass' ? await loadWeekendDeviations(record, lay.fields).catch(() => null) : null;
            const { blob } = wk
                ? await generateServiceTitlePdf(wk.master, wk.effs, lay.fields, worksData, benutzerData, composerData, { deviations: wk.deviations, standardLabel: wk.masterLabel })
                : await generateServiceTitlePdf(record, getWeekendServices(record, diensteData), lay.fields, worksData, benutzerData, composerData);
            if (!blob) continue;
            const src = await window.PDFLib.PDFDocument.load(await blob.arrayBuffer());
            (await out.copyPages(src, src.getPageIndices())).forEach(p => out.addPage(p));
            sheets++;
        } catch (e) { logger.warn('[OverviewPrint] sheet skipped', r.id, e); }
    }
    if (!sheets) return 0;
    progress('Saving…');
    const bytes = await out.save();
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: `Overview_${from}_to_${until}.pdf` });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    return sheets;
}
