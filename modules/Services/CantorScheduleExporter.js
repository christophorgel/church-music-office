/**
 * /modules/Kantoren/CantorScheduleExporter.js
 * Zust�ndig f�r die reine PDF-Generierung.
 */
import { logger } from '/src/core/logger.js';
import { configService } from '/src/core/config-service.js';
import { formatDay, formatMonth, weekdayOf, formatClock } from '/src/core/parish-time.js';

/**
 * @param {string} startDay - first day, 'YYYY-MM-DD' (the parish's today when sent)
 * @param {string} endDay - last day, 'YYYY-MM-DD'
 */
export async function generateCantorPDFBlob(startDay, endDay, services, allCantors) {
    logger.info('[CantorExporter] Generating Clean PDF Blob...');

    // 1. Bibliotheken laden
    if (!window.jspdf) {
        const script = document.createElement('script');
        script.src = 'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js';
        document.head.appendChild(script);
        await new Promise(resolve => script.onload = resolve);
    }
    
    if (!window.jspdf.jsPDF.API.autoTable) {
        const atScript = document.createElement('script');
        atScript.src = 'https://cdnjs.cloudflare.com/ajax/libs/jspdf-autotable/3.8.2/jspdf.plugin.autotable.min.js';
        document.head.appendChild(atScript);
        await new Promise(resolve => atScript.onload = resolve);
    }

    // 2. Initialisierung PDF
    const { jsPDF } = window.jspdf;
    const pdf = new jsPDF('p', 'pt', 'a4'); 
    const MARGIN = 40;
    const PAGE_W = pdf.internal.pageSize.getWidth();

    // Hilfsfunktionen
    const getCantorName = (id) => {
        const c = allCantors.find(k => String(k.id) === String(id));
        return c ? c.name : '-';
    };

    // 3. Daten filtern und sortieren (Ausschluss 5, 6, 9, 10)
    const excludedTypes = [5, 6, 9, 10]; 
    const WEDDING_TYPE = 8;
    const relevantServices = services
        .filter(s => {
            const isInRange = s.datum >= startDay && s.datum <= endDay;
            const isNotExcluded = !excludedTypes.includes(Number(s.typCode));
            // Hochzeiten ohne Kantor sind reine Platzhalter-Termine (Datum steht,
            // Besetzung offen) und gehoeren nicht auf den Kantoren-Plan.
            const isUnstaffedWedding = Number(s.typCode) === WEDDING_TYPE && !s.kantorId;
            return isInRange && isNotExcluded && !isUnstaffedWedding;
        })
        .sort((a, b) => (a.datum + a.uhrzeit).localeCompare(b.datum + b.uhrzeit));

    // 4. Header Design
    pdf.setFontSize(18);
    pdf.setFont('helvetica', 'bold');
    const churchShort = configService.get('church_name', 'St. Ignatius');
    pdf.text(`Cantor Schedule ${churchShort}`, PAGE_W / 2, 50, { align: 'center' });
    
    pdf.setFontSize(10);
    pdf.setFont('helvetica', 'normal');
    const dateRangeStr = `${formatDay(startDay, 'medium')} - ${formatDay(endDay, 'medium')}`;
    pdf.text(dateRangeStr, PAGE_W / 2, 70, { align: 'center' });

    // 5. Tabellen-Body mit Leerzeilen nach Sonntagen
    const tableBody = [];
    let currentMonth = '';

    relevantServices.forEach((s, index) => {
        const monthName = formatMonth(s.datum.slice(0, 7));
        const dayOfWeek = weekdayOf(s.datum); // 0 = Sunday

        // Monats-Header
        if (monthName !== currentMonth) {
            tableBody.push([{
                content: monthName.toUpperCase(),
                colSpan: 5,
                styles: { fillColor: [241, 245, 249], fontStyle: 'bold', textColor: [51, 65, 85], halign: 'center' }
            }]);
            currentMonth = monthName;
        }

        // Event Name mit Labels
        let eventDisplay = s.feast;
        if (s.choirName) eventDisplay += ` (${s.choirName})`;

        tableBody.push([
            formatDay(s.datum, { weekday: 'short' }),
            formatDay(s.datum, 'short'),
            formatClock(s.uhrzeit),
            eventDisplay,
            getCantorName(s.kantorId)
        ]);

        // LEERZEILE NACH SONNTAG (Wochen-Trenner)
        const nextService = relevantServices[index + 1];
        if (dayOfWeek === 0 && nextService) {
            if (weekdayOf(nextService.datum) !== 0) {
                tableBody.push([{ content: '', colSpan: 5, styles: { minCellHeight: 15, fillColor: [255, 255, 255] } }]);
            }
        }
    });

    // 6. Tabelle generieren
    pdf.autoTable({
        startY: 90,
        head: [['Day', 'Date', 'Time', 'Feast / Event', 'Cantor']],
        body: tableBody,
        theme: 'grid',
        headStyles: { fillColor: [30, 41, 59], textColor: 255 },
        styles: { font: 'helvetica', fontSize: 9 },
        columnStyles: { 4: { fontStyle: 'bold' } },
        drawRow: (row, data) => {
            if (row.raw[0] && row.raw[0].colSpan === 5 && data.cursor.y > pdf.internal.pageSize.height - 100) {
                pdf.addPage();
                data.cursor.y = MARGIN;
            }
        }
    });

    // 7. Footer 
    const finalY = pdf.lastAutoTable.finalY + 30;
    pdf.setFontSize(9);
    pdf.setFont('helvetica', 'italic');
    pdf.text('Warm up: 30 minutes before the service starts.', MARGIN, finalY);
    pdf.text('Please coordinate any changes with your colleagues.', MARGIN, finalY + 15);

    return pdf.output('blob');
}