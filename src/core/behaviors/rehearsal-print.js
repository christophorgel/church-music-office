/**
 * src/core/behaviors/rehearsal-print.js — „🖨 Print plan“ im Proben-Fenster (08.10.2026).
 * Druckt den Probenplan als PDF: Chor, Datum, Zeit, Eröffnungsgebet, Warm-up, Service music, Pieces mit
 * Zeiten, zum Schluss das Evangelium des kommenden Sonntags (Stelle aus dessen Dienst), Notes.
 * Liest die Werte aus dem offenen Fenster (auch ungespeicherte Änderungen). Self-registering.
 */
import { behaviorRegistry } from '/src/core/behavior-registry.js';
import { dataService } from '/src/core/data-service.js';
import { configService } from '/src/core/config-service.js';
import { notify } from '/src/core/notifications.js';
import { logger } from '/src/core/logger.js';
import { parseDay, nextWeekday, formatDay } from '/src/core/parish-time.js';

async function loadJsPDF() {
    if (!window.jspdf) await import('https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js');
    return window.jspdf.jsPDF;
}

const htmlToText = (s) => {
    const div = document.createElement('div');
    div.innerHTML = String(s || '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li)>/gi, '\n');
    return (div.textContent || '').replace(/\n{3,}/g, '\n\n').trim();
};

function composerName(id, composers) {
    const c = (composers || []).find(x => String(x.ComposerID ?? x.fields?.ComposerID) === String(id));
    if (!c) return '';
    const f = c.fields || c;
    return [f.FirstName, f.LastName].map(v => String(v || '').trim()).filter(Boolean).join(' ');
}

/** Evangelium-Stelle des ersten Sonntags nach dem Datum, aus einem Dienst dieses Sonntags */
function sundayGospel(iso, dienste) {
    const d = parseDay(String(iso ?? '').slice(0, 10));
    if (!d) return null;
    const day = nextWeekday(d, 0, { strict: true });   // der Sonntag danach (an einem Sonntag: der nächste)
    const f = (r, k) => r?.fields?.[k] ?? r?.[k] ?? '';
    const svc = (dienste || []).filter(r => String(f(r, 'Datum')).slice(0, 10) === day && String(f(r, 'Evangelium')).trim())
        .sort((a, b) => String(f(a, 'Uhrzeit')).localeCompare(String(f(b, 'Uhrzeit'))))[0];
    if (!svc) return null;
    const date = formatDay(day, 'weekday-long');
    return { ref: String(f(svc, 'Evangelium')).trim(), label: [date, String(f(svc, 'Feast')).trim()].filter(Boolean).join(' · ') };
}

/** Werte aus dem offenen Proben-Fenster sammeln */
async function collectPlan(ctx) {
    const dlg = ctx.dlg;
    const p = `${ctx.prefix}Details`;
    const val = (id) => (document.getElementById(id)?.value || '').trim();
    const rec = ctx.record || {};
    const get = (k) => rec.fields?.[k] ?? rec[k] ?? '';
    const timeOf = (field) => {
        const el = dlg.querySelector(`.form-field[data-field="${field}"] input`);
        return el?._usCtrl?.getValue?.() || el?.value || '';
    };
    const fmt12 = (v) => {
        const m = String(v || '').match(/^(\d{1,2}):(\d{2})/);
        if (!m || /[ap]m/i.test(v)) return String(v || '').trim();
        const h = +m[1];
        return `${(h % 12) || 12}:${m[2]} ${h < 12 ? 'AM' : 'PM'}`;
    };

    const [works, composers, dienste] = await Promise.all([dataService.load('Works'), dataService.load('Composer'), dataService.load('Dienste')]);
    const findWork = (id) => (works || []).find(w => String(w.fields?.WorksID ?? w.WorksID ?? w.id) === String(id));

    const rows = [{ time: '', title: 'Opening prayer', sub: '' }];
    const wuVon = dlg.querySelector('[data-wu="von"]')?.value || '';
    const wuBis = dlg.querySelector('[data-wu="bis"]')?.value || '';
    rows.push({ time: wuVon ? `${wuVon} – ${wuBis}` : '', title: 'Warm-up', sub: '' });

    // Piece 1 = Service music (Mappe eines Sonntags)
    const smSel = dlg.querySelector('.rsm-svc');
    if (smSel && smSel.value !== 'none') {
        const label = (smSel.selectedOptions[0]?.textContent || '').replace(/^Automatic — /, '').replace(/ \(next Sunday the choir sings\)$/, '').trim();
        rows.push({ time: [val(`${p}Von0`), val(`${p}Bis0`)].filter(Boolean).join(' – '), title: 'Service music', sub: label });
    }

    // Pieces 2… aus dem Layout (music-select + passendes Zeitpaar)
    const fields = (ctx.layout?.sections || []).flatMap(s => s.fields || []);
    const allPieces = fields.filter(f => f.type === 'music-select');
    const pieces = allPieces.filter(f => f.group !== 'section-leader');
    const slPieces = allPieces.filter(f => f.group === 'section-leader');
    const pairs = fields.filter(f => f.type === 'time-pair');
    pieces.forEach((f, i) => {
        const id = val(`${p}${f.id}`);
        if (!id) return;
        const sel = document.getElementById(`${p}${f.id}`);
        const w = findWork(id);
        const title = String(w?.fields?.Title ?? w?.Title ?? sel?.selectedOptions[0]?.textContent ?? '').trim();
        const comp = composerName(w?.fields?.ComposerID ?? w?.ComposerID, composers);
        const pair = pairs.find(t => t.pairIndex === i + 1);
        const time = pair ? [val(`${p}Von${pair.pairIndex}`), val(`${p}Bis${pair.pairIndex}`)].filter(Boolean).join(' – ') : '';
        rows.push({ time, title, sub: comp });
    });

    // Schluss: Evangelium des kommenden Sonntags (erster Sonntag nach der Probe)
    const gospel = sundayGospel(String(get('Datum') || '').slice(0, 10), dienste);
    if (gospel) rows.push({ time: '', title: `Gospel of the coming Sunday: ${gospel.ref}`, sub: gospel.label });

    // Section Leader Rehearsal (eigene Stücke, nach der Chorprobe)
    const slRows = [];
    slPieces.forEach((f, i) => {
        const id = val(`${p}${f.id}`);
        if (!id) return;
        const sel = document.getElementById(`${p}${f.id}`);
        const w = findWork(id);
        const title = String(w?.fields?.Title ?? w?.Title ?? sel?.selectedOptions[0]?.textContent ?? '').trim();
        const comp = composerName(w?.fields?.ComposerID ?? w?.ComposerID, composers);
        const pair = pairs.find(t => t.pairIndex === pieces.length + i + 1);
        const time = pair ? [val(`${p}Von${pair.pairIndex}`), val(`${p}Bis${pair.pairIndex}`)].filter(Boolean).join(' – ') : '';
        slRows.push({ time, title, sub: comp });
    });
    if (slRows.length) rows.push({ time: '', title: 'Section Leader Rehearsal', sub: '', heading: true }, ...slRows);

    const notesEl = document.getElementById(`${p}Bemerkung`);
    const notes = htmlToText(notesEl?.value || get('Bemerkung'));
    const choirs = (dlg.querySelector('.choir-ms-text')?.textContent || '').trim();
    const start = fmt12(timeOf('Uhrzeit') || get('Uhrzeit'));
    const end = fmt12(timeOf('EndTime') || get('EndTime'));
    return {
        date: String(get('Datum') || '').slice(0, 10),
        choirs: /^No Choir/i.test(choirs) ? '' : choirs,
        time: [start, end].filter(Boolean).join(' – '),
        dress: !!dlg.querySelector('.form-field[data-field="DressRehearsal"] input')?.checked,
        cancelled: !!dlg.querySelector('.form-field[data-field="NoRehearsal"] input')?.checked,
        rows, notes,
    };
}

async function buildPdf(plan) {
    const jsPDF = await loadJsPDF();
    const pdf = new jsPDF({ unit: 'pt', format: 'letter' });
    const W = pdf.internal.pageSize.getWidth(), H = pdf.internal.pageSize.getHeight();
    const M = 50, ACCENT = [0, 102, 153];
    let y = M;
    const need = (h) => { if (y + h > H - M) { pdf.addPage(); y = M; } };

    pdf.setFont('helvetica', 'bold'); pdf.setFontSize(18); pdf.setTextColor(0, 0, 0);
    pdf.text(configService.get('church_full_name', ''), W / 2, y, { align: 'center' }); y += 18;
    pdf.setFont('helvetica', 'normal'); pdf.setFontSize(11); pdf.setTextColor(100, 100, 100);
    pdf.text(plan.dress ? 'Dress Rehearsal Plan' : 'Rehearsal Plan', W / 2, y, { align: 'center' }); y += 10;
    pdf.setDrawColor(...ACCENT); pdf.setLineWidth(2); pdf.line(M, y, W - M, y); y += 26;

    pdf.setFont('helvetica', 'bold'); pdf.setFontSize(16); pdf.setTextColor(...ACCENT);
    pdf.text(plan.choirs || 'Choir Rehearsal', W / 2, y, { align: 'center' }); y += 20;
    const dateTxt = formatDay(String(plan.date ?? '').slice(0, 10), 'full');
    pdf.setFont('helvetica', 'normal'); pdf.setFontSize(11); pdf.setTextColor(60, 60, 60);
    pdf.text([dateTxt, plan.time].filter(Boolean).join('  ·  '), W / 2, y, { align: 'center' }); y += 18;
    if (plan.cancelled) {
        pdf.setFont('helvetica', 'bold'); pdf.setTextColor(185, 28, 28);
        pdf.text('CANCELLED — no rehearsal', W / 2, y, { align: 'center' }); y += 18;
    }
    y += 12;

    // Ablauf
    const TIME_W = 120, textX = M + TIME_W, textW = W - M - textX;
    pdf.setFont('helvetica', 'bold'); pdf.setFontSize(12); pdf.setTextColor(0, 0, 0);
    pdf.text('Schedule', M, y); y += 6;
    pdf.setDrawColor(...ACCENT); pdf.setLineWidth(1); pdf.line(M, y, W - M, y); y += 18;
    plan.rows.forEach((r, i) => {
        pdf.setFontSize(12);
        const tl = pdf.splitTextToSize(r.title || '', textW);
        pdf.setFontSize(10);
        const sl = r.sub ? pdf.splitTextToSize(r.sub, textW) : [];
        const h = tl.length * 15 + sl.length * 13 + 12;
        need(h);
        pdf.setFont('helvetica', 'normal'); pdf.setFontSize(11); pdf.setTextColor(...ACCENT);
        pdf.text(r.time || '', M, y);
        pdf.setFont('helvetica', 'bold'); pdf.setFontSize(12); pdf.setTextColor(...(r.heading ? ACCENT : [0, 0, 0]));
        pdf.text(tl, r.heading ? M : textX, y);
        let yy = y + tl.length * 15 - 2;
        if (sl.length) {
            pdf.setFont('helvetica', 'normal'); pdf.setFontSize(10); pdf.setTextColor(90, 90, 90);
            pdf.text(sl, textX, yy); yy += sl.length * 13;
        }
        y = yy + 4;
        if (i < plan.rows.length - 1) { pdf.setDrawColor(226, 232, 240); pdf.setLineWidth(0.5); pdf.line(M, y - 6, W - M, y - 6); }
        y += 8;
    });

    if (plan.notes) {
        y += 10; need(60);
        pdf.setFont('helvetica', 'bold'); pdf.setFontSize(12); pdf.setTextColor(0, 0, 0);
        pdf.text('Notes', M, y); y += 6;
        pdf.setDrawColor(...ACCENT); pdf.setLineWidth(1); pdf.line(M, y, W - M, y); y += 16;
        pdf.setFont('helvetica', 'normal'); pdf.setFontSize(11); pdf.setTextColor(30, 30, 30);
        for (const line of pdf.splitTextToSize(plan.notes, W - 2 * M)) { need(15); pdf.text(line, M, y); y += 15; }
    }
    return pdf;
}

behaviorRegistry['rehearsal-print'] = {
    label: 'Print rehearsal plan',
    description: 'Prints the rehearsal plan (warm-up, service music, pieces with times, notes) as a PDF.',
    hasButton: true,
    defaultPosition: 'footer',
    params: {},
    async init(ctx) {
        const btn = ctx.dlg.querySelector(`#btn${ctx.prefix.charAt(0).toUpperCase() + ctx.prefix.slice(1)}PrintPlan`);
        if (!btn) return;
        btn.onclick = async () => {
            btn.disabled = true;
            try {
                const plan = await collectPlan(ctx);
                const pdf = await buildPdf(plan);
                const url = URL.createObjectURL(pdf.output('blob'));
                const win = window.open(url, '_blank');
                if (!win) {   // Popup blockiert → herunterladen
                    const a = document.createElement('a');
                    a.href = url; a.download = `Rehearsal-Plan_${plan.date || 'plan'}.pdf`;
                    document.body.appendChild(a); a.click(); a.remove();
                }
                setTimeout(() => URL.revokeObjectURL(url), 60000);
            } catch (e) {
                logger.error('[rehearsal-print] failed', e);
                notify.error('Could not create the rehearsal plan: ' + e.message);
            } finally { btn.disabled = false; }
        };
    }
};
