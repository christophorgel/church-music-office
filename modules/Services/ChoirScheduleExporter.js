/**
 * /modules/Services/ChoirScheduleExporter.js
 * Verwaltet den Export des Chorplans als PDF (Download & Blob)
 * 
 * UPDATED: US Letter Portrait Format
 */

import { dataService } from '/src/core/data-service.js';
import { warmUpLocation } from '/src/core/warmup-location.js';
import { notify } from '/src/core/notifications.js';
import { logger } from '/src/core/logger.js';
import { parishToday, parishMonth, monthsFrom, lastDayOfMonth, formatDay, formatMonth, weekdayOf, formatClock } from '/src/core/parish-time.js';
import { getTypeName, getTypeCategory } from '/src/core/service-types.js';
import { configService } from '/src/core/config-service.js';

let allServicesRef = [];
let choirMapRef = {};
// Auswahl der Chöre im Download-Dialog (21.10.2026): Set der ChoirIDs oder null = alle wie bisher
let choirFilter = null;

/** Chöre, die ab heute in den nächsten 12 Monaten in einem Dienst eingetragen sind (für die Auswahl). */
function choirsInUse(services) {
    const from = parishToday(), until = lastDayOfMonth(monthsFrom(parishMonth(), 12).pop());
    const ids = new Set();
    for (const s of services) {
        if (!s.datum || s.datum < from || s.datum > until) continue;
        if (String(s.status || '').toLowerCase() === 'ghost') continue;
        (s.choirIds || []).forEach(id => { if (choirMapRef[id]) ids.add(String(id)); });
    }
    return [...ids].map(id => ({ id, name: choirMapRef[id].name || 'Choir' }))
        .sort((a, b) => a.name.localeCompare(b.name));
}

// ============================================================
// 1. DIALOG - Identisch mit openCantorRangeDialog()
// ============================================================

/**
 * Öffnet den Choir Schedule Export Dialog
 * EXAKT gleicher Stil wie openCantorRangeDialog in Services.js
 * 
 * @param {Array} services - Services Array
 * @param {string} defaultEndMonth - Vorausgewählter Monat 'YYYY-MM', optional
 */
export function openChoirScheduleDialog(services, defaultEndMonth = null, choirMap = {}) {
    allServicesRef = services;
    choirMapRef = choirMap;
    
    // Preload PDF libs
    loadJsPDF().catch(e => logger.warn('Preload failed', e));

    // Dialog erstellen oder wiederverwenden
    let dlg = document.querySelector('#choirRangeDialog');
    if (!dlg) {
        dlg = document.createElement('dialog');
        dlg.id = 'choirRangeDialog';
        dlg.className = 'email-draft-dialog';
        document.body.appendChild(dlg);
    }

    // EXAKT gleiche HTML-Struktur wie cantorRangeDialog
    dlg.innerHTML = `
        <div class="email-modal-content" style="width: 400px;">
            <div class="email-modal-header">
                <h2>🎵 Export Choir Schedule</h2>
                <button type="button" class="email-close-btn" data-action="close">×</button>
            </div>
            <div class="email-modal-body">
                <p style="margin-bottom: 1rem; font-size: 0.9rem; color: #9ca3af;">
                    Select the end month for the export. The list starts from today and groups services by month.
                </p>
                <div class="email-form-group">
                    <label for="choirEndMonth">EXPORT UNTIL END OF:</label>
                    <select id="choirEndMonth" class="email-form-control"></select>
                </div>
                <div class="email-form-group">
                    <label>CHOIRS:</label>
                    <div id="choirPick" style="display:flex;flex-direction:column;gap:6px;max-height:220px;overflow:auto;padding:2px 0;"></div>
                </div>
            </div>
            <div class="email-modal-footer">
                <button type="button" class="email-btn email-btn-cancel" data-action="close">Cancel</button>
                <button type="button" id="choirConfirmBtn" class="email-btn email-btn-primary">Generate PDF</button>
            </div>
        </div>`;

    // Monatsliste: rollende 12 Monate ab dem laufenden Monat der Pfarrei, jeder MIT Jahreszahl.
    // Wird bei jedem Öffnen neu gebaut, steht also nie auf einem alten Jahr.
    const sel = dlg.querySelector('#choirEndMonth');
    sel.innerHTML = '';
    for (const ym of monthsFrom(parishMonth(), 12)) {
        const opt = document.createElement('option');
        opt.value = ym;
        opt.textContent = formatMonth(ym);
        sel.appendChild(opt);
    }

    // Vorauswahl: der gewünschte Monat, wenn er in der Liste steht, sonst der laufende Monat.
    const hit = defaultEndMonth && [...sel.options].find(o => o.value === defaultEndMonth);
    sel.value = hit ? hit.value : sel.options[0].value;

    // Chöre: alle angehakt = ganzer Plan wie bisher (inkl. Proben/Konzerte ohne Chor)
    const pick = dlg.querySelector('#choirPick');
    const choirs = choirsInUse(services);
    pick.innerHTML = `<label style="display:flex;gap:8px;align-items:center;font-weight:600;cursor:pointer;text-transform:none;letter-spacing:normal;font-size:14px;">
            <input type="checkbox" data-choir-all checked> All choirs</label>`
        + choirs.map(c => `<label style="display:flex;gap:8px;align-items:center;padding-left:18px;cursor:pointer;text-transform:none;letter-spacing:normal;font-size:14px;font-weight:400;">
            <input type="checkbox" data-choir-id="${c.id}" checked> ${c.name.replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]))}</label>`).join('');
    const boxes = () => [...pick.querySelectorAll('[data-choir-id]')];
    const allBox = pick.querySelector('[data-choir-all]');
    pick.onchange = (e) => {
        if (e.target === allBox) boxes().forEach(b => { b.checked = allBox.checked; });
        else allBox.checked = boxes().every(b => b.checked);
    };

    // Close handlers
    dlg.querySelectorAll('[data-action="close"]').forEach(btn => {
        btn.onclick = () => dlg.close();
    });

    // Confirm handler - EXAKT wie bei Cantor
    dlg.querySelector('#choirConfirmBtn').onclick = async () => {
        // Ab heute (Pfarrei) bis zum letzten Tag des gewählten Monats
        const endMonth = sel.value;
        const chosen = boxes().filter(b => b.checked).map(b => b.dataset.choirId);
        if (!chosen.length) { notify.warning('Please pick at least one choir'); return; }
        choirFilter = chosen.length === boxes().length ? null : new Set(chosen);
        dlg.close();
        await handleDownload(parishToday(), lastDayOfMonth(endMonth));
    };

    dlg.showModal();
}

async function handleDownload(startDay, endDay) {
    const btn = document.querySelector('#btnDownloadSchedule');
    // innerHTML sichern, nicht textContent: der Knopf enthaelt ein SVG-Icon.
    const originalHTML = btn?.innerHTML;
    
    try {
        if (btn) {
            btn.disabled = true;
            btn.textContent = 'Generating PDF...';
        }

        const jsPDF = await loadJsPDF();
        // US Letter Landscape: 'l' = landscape, 'letter' = US Letter (11" x 8.5")
        const doc = new jsPDF('l', 'pt', 'letter');

        await generatePDFCore(doc, startDay, endDay);

        const [fileYear, fileMonth] = endDay.split('-').map(Number);
        const tag = choirFilter ? '_' + [...choirFilter].map(id => choirMapRef[id]?.name || id).join('_').replace(/[^A-Za-z0-9_]+/g, '') : '';
        doc.save(`Choir_Schedule${tag}_${fileYear}_${fileMonth}.pdf`);

        notify.success('PDF successfully generated');
    } catch (error) {
        logger.error('Choir PDF Generation failed', error);
        notify.error('PDF Generation failed: ' + error.message);
    } finally {
        if (btn) {
            btn.disabled = false;
            if (originalHTML) btn.innerHTML = originalHTML;
        }
    }
}

/**
 * Öffentliche Funktion für Email-Versand (gibt Blob zurück)
 * @param {string} startDay - first day, 'YYYY-MM-DD'
 * @param {string} endDay - last day, 'YYYY-MM-DD'
 */
export async function generatePDFBlob(startDay, endDay, services, choirMap = null) {
    allServicesRef = services;
    if (choirMap) choirMapRef = choirMap;
    choirFilter = null;   // E-Mail-Versand: ganzer Plan wie bisher

    const jsPDF = await loadJsPDF();
    // US Letter Landscape
    const doc = new jsPDF('l', 'pt', 'letter');

    await generatePDFCore(doc, startDay, endDay);

    return doc.output('blob');
}

// ============================================================
// 2. PDF CORE LOGIC
// ============================================================

let pdfLibPromise = null;

function loadJsPDF() {
    if (pdfLibPromise) return pdfLibPromise;

    pdfLibPromise = new Promise(async (resolve, reject) => {
        try {
            if (!window.jspdf) {
                await import('https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js');
            }
            const jsPDF = window.jspdf.jsPDF;
            window.jsPDF = window.jsPDF || jsPDF;

            if (typeof jsPDF.prototype.autoTable === 'undefined') {
                await import('https://cdnjs.cloudflare.com/ajax/libs/jspdf-autotable/3.8.2/jspdf.plugin.autotable.min.js');
            }
            resolve(jsPDF);
        } catch (e) {
            pdfLibPromise = null;
            reject(e);
        }
    });
    return pdfLibPromise;
}

/**
 * True, wenn dem Service ausschließlich "Section Leaders" als Chor zugeordnet ist.
 */
function isOnlySectionLeaders(service) {
    return typeof service?.choirName === 'string'
        && /^\s*section\s+leaders\s*$/i.test(service.choirName);
}

/**
 * True, wenn Section Leaders zusammen mit dem Church Choir singen („Section Leaders Solo": SL singen den Anthem,
 * der Chor die Messteile). Mit anderen Gruppen ohne Church Choir (z. B. Children's Choir, 25.12.) ist es kein Solo.
 */
function isSectionLeadersWithOthers(service) {
    if (typeof service?.choirName !== 'string') return false;
    const parts = service.choirName.split(',').map(s => s.trim()).filter(Boolean);
    if (parts.length < 2) return false;
    return parts.some(p => /^section\s+leaders$/i.test(p)) && parts.some(p => /^church\s+choir$/i.test(p));
}
/** Section Leaders mit anderen Gruppen, aber ohne Church Choir → Hinweis „no Church Choir" (Nutzer 21.11.2026). */
function isSectionLeadersWithoutChurchChoir(service) {
    if (typeof service?.choirName !== 'string') return false;
    const parts = service.choirName.split(',').map(s => s.trim()).filter(Boolean);
    return parts.length >= 2 && parts.some(p => /^section\s+leaders$/i.test(p)) && !parts.some(p => /^church\s+choir$/i.test(p));
}

/**
 * True für reguläre Messen (ServiceTypes-Kategorie „service") — nur dort wird das
 * Chorstueck ausgewiesen, nicht bei Proben, Konzerten, Hochzeiten oder Beerdigungen.
 */
function isMassType(service) {
    return getTypeCategory(Number(service?.typCode)) === 'service';
}

/**
 * Holt die Chorstueck-Titel für den Zeitraum (DiensteID → Werktitel): das Feld „Choir Anthem“ (PostCommunionAnthem)
 * (api/choir-anthems.php). Der Titel kommt aus Works und wird serverseitig aufgelöst, damit
 * nicht die ganze Works-Tabelle geladen werden muss.
 */
async function fetchAnthemTitles(startISO, endISO) {
    try {
        const res = await fetch(`/api/choir-anthems.php?from=${startISO}&to=${endISO}`, { credentials: 'same-origin' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        return (data && typeof data === 'object' && !data.error) ? data : {};
    } catch (e) {
        // Anthem-Titel sind Beiwerk — der Plan wird ohne sie erzeugt statt gar nicht.
        logger.warn('[ChoirSchedule] Anthem titles could not be loaded', e);
        return {};
    }
}

/**
 * Prüft ob eine Chorprobe "regulär" ist anhand der Chorgruppen-Zeiten.
 */
function isRegularRehearsal(service) {
    if (service.typCode !== 5) return true;

    let dayOfWeek = -1;
    try { dayOfWeek = weekdayOf(service.datum); } catch { /* kein Datum */ }
    const time = (service.uhrzeit || '').slice(0, 5);

    const choirIds = service.choirIds || [];
    const choirsToCheck = choirIds.length > 0
        ? choirIds.map(id => choirMapRef[id]).filter(Boolean)
        : Object.values(choirMapRef);

    return choirsToCheck.some(choir => {
        if (choir.rehearsalDay === null || choir.rehearsalDay === undefined) return false;
        if (choir.rehearsalDay !== dayOfWeek) return false;
        if (!time || !choir.rehearsalTime) return choir.rehearsalDay === dayOfWeek;
        return time === choir.rehearsalTime;
    });
}

async function generatePDFCore(doc, startDay, endDay) {
    const PAGE_W = doc.internal.pageSize.getWidth();   // 612 pt für Letter
    const PAGE_H = doc.internal.pageSize.getHeight();  // 792 pt für Letter
    const MARGIN = 36; // Etwas schmaler für Portrait

    // Filtern
    const filteredServices = allServicesRef.filter(s => {
        if (!s.datum) return false;
        if (s.datum < startDay || s.datum > endDay) return false;

        const tc = s.typCode;
        // Vorläufige Termine (Status „ghost" = Tentative, z. B. Recitals in Planung) gehören nicht in den Chorplan
        if (String(s.status || '').toLowerCase() === 'ghost') return false;
        const hasChoir = Array.isArray(s.choirIds) && s.choirIds.length > 0;
        // Auswahl im Dialog: nur Dienste, in denen einer der gewählten Chöre eingetragen ist
        if (choirFilter) return hasChoir && s.choirIds.some(id => choirFilter.has(String(id)));
        // Rehearsals (5/6) and concerts (9) always show.
        // Anything else (masses, school services, …) only shows if a choir is actually
        // assigned in ServiceChoirs — the WithChoir flag alone is not enough.
        return tc === 5 || tc === 6 || tc === 9 || hasChoir;
    }).sort((a, b) => (a.datum + a.uhrzeit).localeCompare(b.datum + b.uhrzeit));

    if (filteredServices.length === 0) {
        throw new Error('No choir events found in this date range.');
    }

    const anthemTitles = await fetchAnthemTitles(startDay, endDay);

    // Gruppieren nach Monat
    const months = [];
    let currentMonthKey = null;
    let currentGroup = null;

    filteredServices.forEach(s => {
        const monthKey = s.datum.slice(0, 7);
        const monthTitle = formatMonth(monthKey);

        if (monthKey !== currentMonthKey) {
            currentMonthKey = monthKey;
            currentGroup = { title: monthTitle, services: [] };
            months.push(currentGroup);
        }
        currentGroup.services.push(s);
    });

    // Header Info
    const periodStr = `${formatMonth(startDay.slice(0, 7))} – ${formatMonth(endDay.slice(0, 7))}`;
    const updateDate = formatDay(parishToday(), 'long');

    // Header zeichnen
    doc.setFillColor(30, 32, 48); 
    doc.rect(0, 0, PAGE_W, 70, 'F');
    
    doc.setTextColor(255, 255, 255);
    doc.setFontSize(20);
    doc.setFont(undefined, 'bold');
    doc.text('CHOIR SCHEDULE', PAGE_W / 2, 28, { align: 'center' });
    
    doc.setFontSize(11);
    doc.setFont(undefined, 'normal');
    const choirNames = choirFilter ? [...choirFilter].map(id => choirMapRef[id]?.name).filter(Boolean).join(', ') : '';
    doc.text(configService.get('church_full_name', 'St. Ignatius Martyr Catholic Church') + (choirNames ? ` · ${choirNames}` : ''), PAGE_W / 2, 45, { align: 'center' });
    doc.text(periodStr, PAGE_W / 2, 60, { align: 'center' });

    doc.setFontSize(8);
    doc.setTextColor(200, 200, 200);
    doc.text(`Last update: ${updateDate}`, PAGE_W - MARGIN, 60, { align: 'right' });

    let yPos = 85;
    
    const headers = [['Day', 'Date', 'Warm-Up', 'Time', 'Event', 'Anthem', 'Location', 'Type']];

    // Tabellen zeichnen
    for (const group of months) {
        if (yPos > PAGE_H - 100) {
            doc.addPage();
            yPos = 40;
        }

        doc.setFillColor(59, 130, 246);
        doc.rect(MARGIN, yPos, PAGE_W - (2 * MARGIN), 18, 'F');
        
        doc.setFontSize(10);
        doc.setTextColor(255, 255, 255);
        doc.setFont(undefined, 'bold');
        doc.text(group.title.toUpperCase(), MARGIN + 8, yPos + 12);
        
        yPos += 18; 

        const body = group.services.map(s => {
            const dayName = formatDay(s.datum, { weekday: 'short' });
            const dateStr = formatDay(s.datum, 'short');
            
            let timeStr = formatClock(s.uhrzeit);
            let eventName = s.feast || getServiceLabel(s.typCode);
            let typeLabel = '';
            
            let warmUp = (s.warmUp && s.warmUp !== '') ? formatClock(s.warmUp) : '–';
            // Ort (eigene Spalte, 21.11.2026): abweichender Ort des Termins (Dienste.Location, fett),
            // sonst der Ort des Einsingens (Choirs.WarmUpLocation/-Exceptions), z. B. „Choir Room“ / „Church“
            const wuLoc = warmUp !== '–' ? warmUpLocation(s.choirIds || [], s.datum, dataService.get('Choirs') || []) : '';
            let place = s.noRehearsal ? '' : (s.location || wuLoc);

            // Anthem nur bei Messen (Feld „Choir Anthem“) — Proben/Konzerte/Hochzeiten bleiben leer.
            const anthem = isMassType(s) ? (anthemTitles[String(s.id)] || '') : '';

            if (s.noRehearsal) {
                eventName = 'NO REHEARSAL';
                typeLabel = 'CANCELLED';
                timeStr = '–';
                warmUp = '–';
                place = '';
            } else if (s.typCode === 5 || s.typCode === 6) {
                // Proben (Choir Rehearsal / SL Rehearsal): Type bleibt leer –
                // die Art der Probe ist bereits über die Zeilenfarbe + Legende erkennbar.
                typeLabel = '';
            } else if (s.choirName) {
                if (isOnlySectionLeaders(s)) {
                    typeLabel = 'ONLY SECTION LEADERS';
                } else if (isSectionLeadersWithOthers(s)) {
                    // Alle Gruppen werden angezeigt; nur bei "Section Leaders" wird "(Solo)" ergänzt.
                    typeLabel = s.choirName.replace(/\bsection\s+leaders\b/i, 'Section Leaders (Solo)');
                } else if (isMassType(s) && isSectionLeadersWithoutChurchChoir(s)) {
                    typeLabel = `${s.choirName} (no Church Choir)`;
                } else {
                    typeLabel = s.choirName;
                }
            }
            else if (s.oneAndDone) typeLabel = 'One & Done';
            else if (s.typCode === 9) typeLabel = 'Concert';
            else if (s.withChoir) typeLabel = 'Service';

            return [dayName, dateStr, warmUp, timeStr, eventName, anthem, place, typeLabel];
        });

        doc.autoTable({
            startY: yPos,
            head: headers,
            body: body,
            theme: 'grid',
            styles: { 
                fontSize: 8, 
                cellPadding: 4, 
                valign: 'middle', 
                lineColor: [200, 200, 200],
                overflow: 'ellipsize'
            },
            headStyles: { fillColor: [240, 240, 240], textColor: [0,0,0], fontStyle: 'bold', fontSize: 7 },
            margin: { left: MARGIN, right: MARGIN },
            tableWidth: PAGE_W - (2 * MARGIN),
            // Landscape Letter: 792pt − 2×36pt Rand = 720pt nutzbar.
            columnStyles: {
                0: { cellWidth: 28 },  // Day
                1: { cellWidth: 40 },  // Date
                2: { cellWidth: 42 },  // Warm-Up
                3: { cellWidth: 42 },  // Time
                4: { cellWidth: 'auto', overflow: 'linebreak' }, // Event (flexibel)
                5: { cellWidth: 130, overflow: 'linebreak' },    // Anthem ("Titel – Komponist", darf umbrechen)
                6: { cellWidth: 62, overflow: 'linebreak' },     // Location
                7: { cellWidth: 95, overflow: 'linebreak' }      // Type (Mehrfach-Chöre umbrechen)
            },
            didParseCell: function(data) {
                if (data.section === 'body') {
                    const rawRow = group.services[data.row.index];
                    if (!rawRow) return;

                    const isPast = rawRow.datum < parishToday();

                    if (isPast) {
                        data.cell.styles.fillColor = [240, 240, 240];
                        data.cell.styles.textColor = [150, 150, 150];
                        return;
                    }

                    if (data.column.index === 6 && rawRow.location && !rawRow.noRehearsal) data.cell.styles.fontStyle = 'bold';

                    if (rawRow.noRehearsal) {
                        data.cell.styles.fillColor = [254, 226, 226];
                        data.cell.styles.textColor = [185, 28, 28];
                        data.cell.styles.fontStyle = 'bold';
                    } else if (rawRow.typCode === 5) {
                        // Reguläre vs. Spezielle Chorprobe
                        if (isRegularRehearsal(rawRow)) {
                            data.cell.styles.fillColor = [254, 249, 195]; // Gelb
                        } else {
                            data.cell.styles.fillColor = [255, 220, 150]; // Orange - Spezielle Probe
                            data.cell.styles.fontStyle = 'bold';
                        }
                    }
                    else if (rawRow.typCode === 6) data.cell.styles.fillColor = [252, 231, 243]; // Pink
                    else if (rawRow.typCode === 9) data.cell.styles.fillColor = [255, 237, 213]; // Orange
                    // Only Section Leaders schlägt das One-&-Done-Flag — die exakte
                    // Chor-Zuweisung ist aussagekräftiger als der generische 1.-Sonntag-Marker.
                    else if (isOnlySectionLeaders(rawRow)) {
                        data.cell.styles.fillColor = [254, 215, 170]; // Orange (passend zur Legende)
                        data.cell.styles.fontStyle = 'bold';
                    }
                    else if (isSectionLeadersWithOthers(rawRow)) {
                        data.cell.styles.fillColor = [237, 233, 254]; // Hellviolett (passend zur Legende)
                    }
                    else if (rawRow.oneAndDone) data.cell.styles.fillColor = [219, 234, 254]; // Hellblau
                    else if (rawRow.withChoir) data.cell.styles.fillColor = [220, 252, 231]; // Grün
                }
            }
        });

        yPos = doc.lastAutoTable.finalY + 20;
    }

    // Legende & Kontakt
    if (yPos > PAGE_H - 220) {
        doc.addPage();
        yPos = 40;
    }

    // Legende Box
    const legendBoxHeight = 165;
    doc.setFillColor(250, 250, 250);
    doc.setDrawColor(230, 230, 230);
    doc.rect(MARGIN, yPos, PAGE_W - 2 * MARGIN, legendBoxHeight, 'FD');
    
    doc.setTextColor(0, 0, 0);
    doc.setFontSize(10);
    doc.setFont(undefined, 'bold');
    doc.text('Legend:', MARGIN + 10, yPos + 15);
    
    const legendItems = [
        { color: [219, 234, 254], title: 'One & Done', desc: '1st Sunday - Participation optional' },
        { color: [237, 233, 254], title: 'Section Leaders Solo', desc: '2nd Sunday - SL sing Anthem, Choir sings Mass Parts' },
        { color: [254, 215, 170], title: 'Only Section Leaders', desc: 'No full choir participation' },
        { color: [254, 249, 195], title: 'Regular Rehearsal', desc: 'Scheduled rehearsal day/time' },
        { color: [255, 220, 150], title: 'Special Rehearsal', desc: 'Non-regular day/time - please note!' },
        { color: [252, 231, 243], title: 'SL Rehearsal', desc: 'Section Leader Rehearsal' },
        { color: [220, 252, 231], title: 'Service', desc: 'Mass with Choir' }
    ];
    
    // Zwei Spalten für Legende
    const colWidth = (PAGE_W - 2 * MARGIN - 20) / 2;
    let legendY = yPos + 30;
    let col = 0;
    
    legendItems.forEach((item, index) => {
        const xOffset = MARGIN + 10 + (col * (colWidth + 10));
        
        doc.setFillColor(...item.color);
        doc.rect(xOffset, legendY - 6, 10, 10, 'F');
        
        doc.setFont(undefined, 'bold'); 
        doc.setFontSize(8); 
        doc.setTextColor(0, 0, 0);
        doc.text(item.title, xOffset + 14, legendY + 1);
        
        doc.setFont(undefined, 'normal'); 
        doc.setFontSize(7);
        doc.setTextColor(80, 80, 80);
        doc.text(item.desc, xOffset + 14, legendY + 10);
        
        // Wechsle Spalte oder nächste Zeile
        if (col === 0) {
            col = 1;
        } else {
            col = 0;
            legendY += 22;
        }
    });

    // Kontakt Box
    yPos += legendBoxHeight + 15;
    
    if (yPos > PAGE_H - 70) { 
        doc.addPage(); 
        yPos = 40; 
    }
    
    doc.setFillColor(245, 245, 245);
    doc.rect(MARGIN, yPos, PAGE_W - 2 * MARGIN, 55, 'F');
    
    doc.setFont(undefined, 'bold'); 
    doc.setFontSize(9);
    doc.setTextColor(0, 0, 0);
    doc.text('Contact:', MARGIN + 10, yPos + 15);
    
    doc.setFont(undefined, 'normal'); 
    doc.setFontSize(9);
    const mdName = configService.get('music_director_name', 'Music Director');
    const mdTitle = configService.get('music_director_title', '');
    doc.text(mdTitle ? `${mdName} - ${mdTitle}` : mdName, MARGIN + 10, yPos + 30);

    doc.setTextColor(59, 130, 246);
    doc.text(configService.get('admin_email', ''), MARGIN + 10, yPos + 43);

    // Seitenzahlen
    const totalPages = doc.internal.getNumberOfPages();
    for (let i = 1; i <= totalPages; i++) {
        doc.setPage(i);
        doc.setFontSize(8);
        doc.setTextColor(128, 128, 128);
        doc.text(`Page ${i} of ${totalPages}`, PAGE_W / 2, PAGE_H - 15, { align: 'center' });
    }
}

// formatClock imported from parish-time.js

function getServiceLabel(code) {
    return getTypeName(Number(code));
}