/**
 * /modale/ServiceMailHelper.js
 * Helper für "PDF for Musicians" und "Send to Organist" Funktionen
 * Sammelt PDF-URLs und öffnet Email Modal
 */

import { dataService } from '/src/core/data-service.js';
import { authService } from '/src/core/auth-service.js';
import { configService } from '/src/core/config-service.js';
import { logger } from '/src/core/logger.js';
import { notify } from '/src/core/notifications.js';
import { showEmailModal } from '/modale/Email.js';
import { SCHOOL_MASS_TITLE } from '/src/core/service-types.js';
import { generateServiceTitlePdf } from '/modale/ServiceTitlePdf.js';
import { fileTypeKey } from '/src/core/file-type-names.js';
import { choirPdfFlags } from '/src/core/choir-pdf-settings.js';
import { addDays, formatDay, parseDay, weekdayOf, weekdayOrNone } from '/src/core/parish-time.js';

// ============================================================
// CONSTANTS & HELPERS
// ============================================================

// Webhook URL from AppConfig
const getWebhookUrl = () => configService.get('kantor_webhook');

// Unterschrift der Mails ({userName}): der Musikdirektor aus Settings → Contacts.
// Stand frueher als 'Christoph' fest im Code — bei einem Wechsel im Amt haette jede
// Mail weiter mit dem alten Namen unterschrieben.
const getSignatureName = () => (configService.get('music_director_name', '') || '').trim() || 'Music Director';

// Helper: Replace placeholders in email templates
function replacePlaceholders(template, replacements) {
    let result = template;
    for (const [placeholder, value] of Object.entries(replacements)) {
        result = result.replace(new RegExp(placeholder.replace(/[{}]/g, '\\$&'), 'g'), value);
    }
    return result;
}

// Helper: Convert Blob to base64 string
function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onloadend = () => {
            const base64 = reader.result.split(',')[1];
            resolve(base64);
        };
        reader.onerror = reject;
        reader.readAsDataURL(blob);
    });
}

// Helper: Upload a PDF blob to temp storage and return the public URL
async function uploadTitlePdf(blob, fileName) {
    const pdfBase64 = await blobToBase64(blob);
    const response = await fetch('/api/temp-pdf.php', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ pdfData: pdfBase64, fileName })
    });
    if (!response.ok) throw new Error(`Title PDF upload failed: ${response.status}`);
    const result = await response.json();
    return result.url;
}

// Reihenfolge der PDFs in der Email (auch für die Anweisungs-Tabelle im Anwesenheitsfenster, EnsembleModal.js)
export const EMAIL_PDF_ORDER = [
    // Vespers: Prelude vorne, Psalmen + Magnificat nach dem Hymnus, Postlude ganz hinten
    'Prelude',
    'Processional',
    'ProcessionBride',
    'HymnOpen',
    'VesperPsalm1',
    'VesperPsalm2',
    'VesperCanticle',
    'Magnificat',
    'Kyrie',
    'Gloria',
    'Psalm',
    'Sequence',
    'Alleluia',
    // Wedding-Sonderslot (Dienste.LitanyOfTheSaints) — direkt nach der Gospel Acclamation
    'LitanyOfTheSaints',
    'HymnOffertory',
    'Holy',
    'MysteryOfFaith',
    'Amen',
    'Agnus',
    'HymnCommunion',
    'PostCommunionAnthem',
    'HymnAfterCommunion',
    'SongOfFarewell',
    'PresentationFlowers',
    'HymnClose',
    'Recessional',
    'Postlude'
];

// Akklamationen / Mass Parts. Das Layout kann ein Feld per Override als `acclamation`
// markieren — diese Liste ist der Fallback, damit die Einstellung „Acclamations in PDFs"
// auch dann greift, wenn im Modal-Builder kein Override gesetzt wurde.
const ACCLAMATION_FIELDS = new Set(['Kyrie', 'Gloria', 'Holy', 'MysteryOfFaith', 'Amen', 'Agnus']);

// Steh-/Sitz-Hinweise in der Choir-Mappe (16.10.2026): blauer Kasten auf der ersten Seite des Stücks
// (api/generate-service-scores.php → scripts/pdftools/stamp-label.mjs). Communion nur bei einer Antiphon.
// Mehrere Zeilen (\n) = mehrere blaue Kästen untereinander.
const CHOIR_POSTURE = {
    Psalm: { text: 'Please stand' },
    Alleluia: { text: 'Please stand' },
    HymnOffertory: { text: 'Please stand · May be seated when done, during organ improvisation' },
    Holy: { text: 'Please stand, then be seated' },
    MysteryOfFaith: { text: 'Please stand until the Lamb of God (if you are able)' },
    HymnCommunion: { text: 'Please stand', titleRx: /antiphon/i },
};

/** Steh-/Sitz-Hinweis für ein Stück der Choir-Mappe, sonst ''. */
function choirPosture(section, worksId) {
    const p = CHOIR_POSTURE[section];
    if (!p) return '';
    if (p.titleRx) {
        const w = (dataService.get('Works') || []).find(x => String(x.id ?? x.fields?.WorksID ?? x.WorksID) === String(worksId));
        if (!p.titleRx.test(String(w?.fields?.Title ?? w?.Title ?? ''))) return '';
    }
    return p.text;
}

/** Mappen mit Steh-/Sitz-Hinweisen: Choir und (seit 24.10.2026) One & Done Choir */
function hasPosture(version) { return version === 'choir' || version === 'oneanddone' || version === 'guest'; }

function isAcclamationField(fieldKey, fieldDef) {
    if (fieldDef?.acclamation) return true;
    return ACCLAMATION_FIELDS.has(fieldKey) || ACCLAMATION_FIELDS.has(fieldDef?.dbKey || '');
}

// Was in die CHOIR-Mappe kommt (Acclamations, Chorstueck, Dismissals), stellt jeder Chor selbst ein.
// Cantor und Organist enthalten IMMER alles — einziger Ort, an dem die Einstellungen ausgewertet werden.
// Seit 29.09.2026 je Chor (Choir → Edit group, src/core/choir-pdf-settings.js); ohne Chor-IDs gelten
// die frueheren pfarreiweiten Schalter als Standard.
const pdfContentFlags = (version, choirIds = []) => (version === 'choir')
    ? choirPdfFlags(choirIds)
    : (version === 'guest') ? guestFlags(choirPdfFlags(choirIds))
    : { includeMassParts: true, includeChoirPiece: true, includeChildrenDismissal: true, includeOciaDismissal: true };
// Guest Singer (18.11.2026): alles aus der Choir-Mappe, dazu immer die Mass Parts (Chorsatz, sonst Melodie)
// und das Chorstueck — Gastsaenger kennen beides nicht. Nur an Diensten mit Zusatzsaengern (Server prueft).
function guestFlags(flags) { return { ...flags, includeMassParts: true, includeChoirPiece: true }; }
const GUEST_FILE = 'Guest Singer.pdf';
const choirIdsFor = (serviceIds, serviceChoirsData) => [...new Set((serviceChoirsData || []).map(r => r.fields ?? r)
    .filter(r => serviceIds.map(String).includes(String(r.DiensteID))).map(r => String(r.ChoirID)))];

// Dienste-IDs mit TATSÄCHLICH zugewiesenem Chor (Junction ServiceChoirs) — robuster als das
// WithChoir-Flag, das stale true sein kann (siehe rotes-X-Bug). Nur dafür gibt es ein Choir-PDF.
function buildChoirServiceIds(serviceChoirsData) {
    return new Set((serviceChoirsData || [])
        .map(r => String((r.fields ?? r).DiensteID ?? (r.fields ?? r).Dienste ?? ''))
        .filter(Boolean));
}

// Ein-/Auszug (Orgel) + Braut-Einzug + Vesper-Vor-/Nachspiel — fehlen in der Cantor- und in der Choir-Version.
const NO_PROCESSION_FIELDS = ['Processional', 'ProcessionBride', 'Recessional', 'Prelude', 'Postlude'];

// One & Done Choir: eigene Mappe „One and Done Choir.pdf" — wie Organist, nur ohne Orgel-Vor-/Nachspiel;
// Mass Parts und Hymn Tunes darin nur als Melodie (pickFileInfosForWork, version 'oneanddone').
// In der Sonntagsmesse heißen die Processional/Recessional, bei der Vesper Prelude/Postlude.
const ONEANDDONE_EXCLUDED_FIELDS = ['Processional', 'Recessional', 'Prelude', 'Postlude'];

/**
 * Sonntags-Dienste des Wochenendes, bei denen der One & Done Choir eingeteilt ist
 * (Chor per Name erkannt: „One & Done" / „One and Done"). Nur für diese Dienste wird die Mappe abgelegt.
 */
function oneAndDoneSundayIds(weekendServices, serviceChoirsData, choirsData) {
    const odChoirs = new Set((choirsData || [])
        .map(c => c.fields ? { id: c.id, ...c.fields } : c)
        .filter(c => /one\s*(&|and)\s*done/i.test(String(c.Name || '')))
        .map(c => String(c.id ?? c.ChoirID ?? '')));
    if (!odChoirs.size) return [];
    const withOd = new Set((serviceChoirsData || [])
        .map(r => r.fields ?? r)
        .filter(r => odChoirs.has(String(r.ChoirID ?? '')))
        .map(r => String(r.DiensteID ?? '')));
    return (weekendServices || [])
        .filter(s => {
            const id = String(s.id ?? s.fields?.id ?? '');
            const day = parseDay(String(s.Datum ?? s.fields?.Datum ?? '').slice(0, 10));
            return id && withOd.has(id) && day && weekdayOf(day) === 0;
        })
        .map(s => s.id ?? s.fields?.id);
}


// ============================================================
// HELPER FUNCTIONS
// ============================================================

function makeAutomationDownloadUrl(worksId, filePath) {
    if (!worksId || !filePath) return '';
    const fileName = String(filePath).split('/').pop();
    const origin = window.location.origin.replace(/\/$/, '');
    const gatewayPath = '/src/server/download_for_automation.php';
    
    const qs = new URLSearchParams({
        worksId: String(worksId),
        file: fileName
    });
    
    return `${origin}${gatewayPath}?${qs.toString()}&token=%%TOKEN%%`;
}

function buildFilesIndex(filesData = [], fileTypesData = []) {
    // Map: numeric TypeID → interner Typ-Schlüssel (e.g. 2 → "chorsatz", auch für „Octavo")
    const typeIdToName = new Map();
    for (const ft of fileTypesData || []) {
        const tid = ft?.fields?.TypeID ?? ft?.TypeID ?? ft?.id;
        const name = fileTypeKey(ft?.fields?.Type ?? ft?.Type);
        if (tid != null && name) typeIdToName.set(String(tid), name);
    }

    const idx = new Map();
    for (const f of filesData) {
        if (!f) continue;
        const worksId = f.fields?.WorksID ?? f.WorksID;
        const fileName = (f.fields?.FileName ?? f.FileName ?? '');
        const filePath = (f.fields?.FilePath ?? f.FilePath ?? '');

        // Nur PDFs gehoeren in die Noten-Mappen. Zu einem Werk liegen auch MP3-Aufnahmen,
        // MIDI/MusicXML, Dorico-Dateien usw. — die kamen ueber den Fallback in
        // pickFileInfosForWork („irgendeine Datei des Werks") in die Items: Ghostscript
        // brach den Merge dann mit „attachment is not a PDF" ab (Cantor.pdf fehlte
        // komplett), und nicht auffindbare Nicht-PDFs erschienen als „Missing files".
        if (!/\.pdf$/i.test(filePath || fileName)) continue;

        let fileType = '';

        // 1. Filename-Präfix (z.B. "Chorsatz - Title (123).pdf")
        const dashIdx = fileName.indexOf(' - ');
        if (dashIdx > 0) {
            fileType = fileTypeKey(fileName.substring(0, dashIdx));
        }

        // 2. FileTypes-Relation (numerische ID) oder String-FileType (Legacy)
        if (!fileType) {
            const rawType = f.fields?.FileTypes ?? f.FileTypes ?? f.fields?.FileType ?? f.FileType ?? '';
            if (rawType !== '' && rawType != null) {
                if (!isNaN(rawType)) {
                    fileType = typeIdToName.get(String(rawType)) || '';
                } else {
                    fileType = fileTypeKey(rawType);
                }
            }
        }

        // 3. Filepath-Substring (letzter Fallback)
        if (!fileType) {
            const plow = filePath.toLowerCase();
            if (plow.includes('chorsatz')) fileType = 'chorsatz';
            else if (plow.includes('klavierauszug')) fileType = 'klavierauszug';
            else if (plow.includes('cantor')) fileType = 'cantor';
            else if (plow.includes('melodie')) fileType = 'melodie';
        }

        const key = `${String(worksId)}|${fileType}`;
        if (!idx.has(key)) idx.set(key, f);
    }
    return idx;
}

/** Werk aus der Rubrik „hymntune" (Gesangbuch-Lied)? */
function isHymnTuneWork(id) {
    const cat = (dataService.get('Category') || []).find(c => String(c.fields?.Category ?? c.Category ?? '').toLowerCase() === 'hymntune');
    const w = (dataService.get('Works') || []).find(x => String(x.id ?? x.fields?.WorksID ?? x.WorksID) === String(id));
    const cid = w?.fields?.CategoryID ?? w?.CategoryID;
    return !!(cat && cid != null && String(cid) === String(cat.id ?? cat.fields?.id));
}

function pickFileInfosForWork(worksId, filesIndex, fieldKey, includeChoirSettings = false, isAcclamation = false, version = '') {
    if (!filesIndex || !worksId) return [];

    const results = [];
    const seen = new Set();
    const tryAdd = (fileType) => {
        const fi = filesIndex.get(`${String(worksId)}|${fileType}`);
        const fp = fi?.fields?.FilePath ?? fi?.FilePath;
        if (!fp) return false;
        const key = fi?.fields?.FilesID ?? fi?.FilesID ?? fi?.id ?? fp;
        if (seen.has(key)) return false;
        seen.add(key);
        results.push(fi);
        return true;
    };

    // Organist (auch One & Done, Funeral, Wedding, School): siehe Regel unten.
    // One & Done Choir (24.10.2026): Mass Parts und Hymn Tunes nur als Melodie (sonst Cantor-Blatt),
    // alles andere wie in der Organisten-Mappe.
    if (version === 'oneanddone') {
        if ((isAcclamation || isHymnTuneWork(worksId)) && (tryAdd('melodie') || tryAdd('cantor'))) return results;
        version = 'organist';
    }
    // Organist (24.10.2026, Nutzerregel „gilt immer"): Piano/Organ → Octavo → Melody, für jedes Feld
    // (auch Psalm/Alleluia). Erst danach Cantor-Blatt und ganz zuletzt Full Score — die stand vorher an
    // zweiter Stelle und schlug fast überall das Octavo (20.000+ Full-Score-Dateien im Archiv).
    // Psalm/Alleluia (31.10.2026): Cantor-Blatt VOR Melody — das Cantor-Blatt hat die Begleitung, die Melody-PDF
    // nur die Gesangslinie (seit dem 27.10. haben die Revie-Psalmen zusätzlich Melody-Dateien).
    const psalmLike = fieldKey === 'Psalm' || fieldKey === 'Alleluia';
    if (version === 'organist' && (tryAdd('klavierauszug') || tryAdd('chorsatz')
        || (psalmLike ? (tryAdd('cantor') || tryAdd('melodie')) : (tryAdd('melodie') || tryAdd('cantor'))) || tryAdd('partitur'))) return results;

    if (fieldKey === 'PostCommunionAnthem') {
        // Chorstueck nach der Kommunion — Cantor-Version: MELODIE (der Kantor soll es kennen); sonst Chorsatz.
        if (version === 'cantor') { if (!tryAdd('melodie') && !tryAdd('cantor')) tryAdd('klavierauszug'); }
        else { if (!tryAdd('chorsatz')) tryAdd('klavierauszug'); }
    } else if (fieldKey === 'Psalm' || fieldKey === 'Alleluia') {
        tryAdd('cantor');
    } else if (includeChoirSettings) {
        // Choir Parts gewünscht → Chorsatz statt Melodie (Fallback: Melodie wenn kein Chorsatz).
        // Gilt AUCH für Akklamationen (Holy/Mystery/Amen/Lamb/Gloria): hat das Mass-Setting
        // einen Chorsatz, bekommen Choir & Organist ihn — nur der Kantor (includeChoirSettings=false)
        // die Melodie. (isAcclamation steuert nur das Ein-/Ausblenden via includeMassParts.)
        if (!tryAdd('chorsatz')) tryAdd('melodie');
    } else {
        tryAdd('melodie');
    }

    if (results.length > 0) return results;

    // Fallback: any file for this work (prefer non-chorsatz if choir not requested)
    let chorsatzFallback = null;
    for (const [key, value] of filesIndex) {
        if (!key.startsWith(`${String(worksId)}|`)) continue;
        const fp = value?.fields?.FilePath ?? value?.FilePath;
        if (!fp) continue;
        if (!includeChoirSettings && key.endsWith('|chorsatz')) {
            chorsatzFallback = value;
            continue;
        }
        results.push(value);
        break;
    }
    if (results.length === 0 && chorsatzFallback) results.push(chorsatzFallback);
    return results;
}

// Ein Tag ('YYYY-MM-DD') als Text, "Sat, October 17"; '' wenn es kein Tag ist
function formatDate(isoDate, options = {}) {
    return formatDay(isoDate, {
        weekday: 'short',
        month: 'long',
        day: 'numeric',
        ...options
    });
}

function formatTime(timeStr) {
    if (!timeStr) return 'TBD';
    
    // Parse hours and minutes
    const [hours, minutes] = timeStr.split(':').map(Number);
    
    // Convert to 12-hour format
    const period = hours >= 12 ? 'pm' : 'am';
    let hour12 = hours % 12;
    if (hour12 === 0) hour12 = 12;
    
    // Format: "5pm" or "7:30am" (ohne Minuten wenn :00)
    if (minutes === 0) {
        return `${hour12}${period}`;
    } else {
        return `${hour12}:${String(minutes).padStart(2, '0')}${period}`;
    }
}

/**
 * Erstellt den dienstName aus Datum und Feast
 * Format: "YYYY-MM-DD - Feast Name"
 */
function buildDienstName(serviceRecord) {
    const datum = serviceRecord?.fields?.Datum ?? serviceRecord?.Datum ?? '';
    const feast = serviceRecord?.fields?.Feast ?? serviceRecord?.Feast ?? 'Service';
    
    if (!datum) return feast;
    
    // Format: "2026-02-01 - 4th Sunday in Ordinary Time"
    return `${datum} - ${feast}`;
}

// ============================================================
// RECIPIENT FUNCTIONS
// ============================================================

export function getWeekendServices(currentService, allServices) {
    const datum = currentService.fields?.Datum ?? currentService.Datum;
    const zeit = currentService.fields?.Uhrzeit ?? currentService.Uhrzeit ?? '';
    
    const serviceDay = parseDay(datum);
    if (!serviceDay) return [currentService];

    const isSunday = weekdayOf(serviceDay) === 0;
    const isNineThirty = zeit.startsWith('09:3');

    if (isSunday && isNineThirty) {
        const saturdayStr = addDays(serviceDay, -1);
        const sundayStr = serviceDay;
        
        return allServices.filter(d => {
            const dDatum = d.fields?.Datum ?? d.Datum;
            const dZeit = d.fields?.Uhrzeit ?? d.Uhrzeit;
            if (dDatum === saturdayStr && dZeit && dZeit.startsWith('17:')) return true;
            if (dDatum === sundayStr && dZeit && (dZeit.startsWith('07:3') || dZeit.startsWith('09:3'))) return true;
            return false;
        });
    }
    return [currentService];
}

function collectCantorEmails(weekendServices, allBenutzer) {
    const emailSet = new Set();
    for (const service of weekendServices) {
        const benutzerId = service.fields?.BenutzerID ?? service.BenutzerID;
        if (!benutzerId) continue;

        const benutzer = allBenutzer.find(b => {
            const id = b.fields?.BenutzerID ?? b.BenutzerID ?? b.fields?.id ?? b.id;
            return String(id) === String(benutzerId);
        });

        const email = benutzer?.fields?.Email ?? benutzer?.Email;
        if (email && email.trim()) emailSet.add(email.trim());
    }
    // Nur die Kantoren (Nutzerwunsch 08.10.2026): kein Principal Organist, keine Kopie an den Absender.
    return withoutSender(Array.from(emailSet));
}

/** Eigene Adresse des Absenders entfernen — wer die Mail schickt, braucht sie nicht noch einmal. */
function withoutSender(emails) {
    const self = String(authService.getUser()?.email || '').trim().toLowerCase();
    return self ? emails.filter(e => e.toLowerCase() !== self) : emails;
}

function collectOrganistEmails(allBenutzer) {
    const organistId = configService.get('contact_principal_organist');
    if (!organistId) return [];
    const organist = allBenutzer.find(b => {
        const id = b.fields?.BenutzerID ?? b.BenutzerID ?? b.fields?.id ?? b.id;
        return String(id) === String(organistId);
    });
    const email = organist?.fields?.Email ?? organist?.Email;
    return email?.trim() ? [email.trim()] : [];
}

/**
 * Mail-Text fuer die automatische Organisten-Mail an Messen — gleicher Aufbau wie die
 * Kantoren-Mail. {organistSchedule} listet je Dienst des Wochenendes den Organisten und
 * dahinter in Klammern den Kantor, falls einer eingeteilt ist.
 */
function buildMassOrganistEmailBody(service, weekendServices, allBenutzer, templateId = 'mass_organist') {
    const feast = service.fields?.Feast ?? service.Feast ?? 'N/A';
    const fullDate = formatDate(service.fields?.Datum ?? service.Datum, {
        weekday: 'long', month: 'long', day: 'numeric', year: 'numeric'
    });
    const timeStr = formatTime(service.fields?.Uhrzeit ?? service.Uhrzeit);

    const nameOf = (id) => {
        if (!id) return '';
        const b = (allBenutzer || []).find(x => {
            const bid = x.fields?.BenutzerID ?? x.BenutzerID ?? x.fields?.id ?? x.id;
            return String(bid) === String(id);
        });
        if (!b) return '';
        const v = b.fields?.Vorname ?? b.Vorname ?? '';
        const n = b.fields?.Nachname ?? b.Nachname ?? '';
        return `${v} ${n}`.trim();
    };

    const sorted = [...(weekendServices || [])].sort((a, b) => {
        const da = (a.fields?.Datum ?? a.Datum ?? ''), db = (b.fields?.Datum ?? b.Datum ?? '');
        const c = String(da).localeCompare(String(db));
        if (c !== 0) return c;
        return String(a.fields?.Uhrzeit ?? a.Uhrzeit ?? '').localeCompare(String(b.fields?.Uhrzeit ?? b.Uhrzeit ?? ''));
    });

    const organistIds = new Set();
    let organistSchedule = '';
    if (sorted.length) {
        organistSchedule = '<ul style="margin: 10px 0; padding-left: 20px;">';
        for (const svc of sorted) {
            const dayStr = formatDate(svc.fields?.Datum ?? svc.Datum);
            const time = formatTime(svc.fields?.Uhrzeit ?? svc.Uhrzeit);
            const oid = svc.fields?.OrganistID ?? svc.OrganistID;
            if (oid) organistIds.add(String(oid));
            const organistName = nameOf(oid) || 'TBD';
            const cantorName = nameOf(svc.fields?.BenutzerID ?? svc.BenutzerID);
            const cantorPart = cantorName ? ` (Cantor: ${cantorName})` : '';
            organistSchedule += `<li style="margin: 5px 0;"><strong>${dayStr}, ${time}:</strong> ${organistName}${cantorPart}</li>`;
        }
        organistSchedule += '</ul>';
    }

    const greeting = organistIds.size > 1 ? 'Dear Organists,' : 'Dear Organist,';

    const subjectTemplate = configService.get(`email_${templateId}_subject`, 'Organ music for {feast} - {serviceDate}');
    const bodyTemplate = configService.get(`email_${templateId}_body`,
        `{greeting}<br><br>Please find the music for the upcoming services:<br><br><strong>Organist Schedule for this weekend:</strong><br><strong>Feast:</strong> {feast}<br>{organistSchedule}<br>Please review the music via the download link below and let me know if you have any questions.<br><br>Best regards,<br>{userName}`);

    const replacements = {
        '{greeting}': greeting,
        '{feast}': feast,
        '{serviceDate}': fullDate,
        '{serviceTime}': timeStr,
        '{organistSchedule}': organistSchedule,
        '{userName}': getSignatureName()
    };

    return {
        subject: replacePlaceholders(subjectTemplate, replacements),
        bodyHtml: replacePlaceholders(bodyTemplate, replacements)
    };
}

/**
 * Organisten des Wochenendes aus der Organist-Spalte der Dienste (Dienste.OrganistID).
 * Derselbe Organist an allen Diensten → eine Adresse. Mehrere verschiedene → alle.
 * Ist nirgends einer gesetzt, geht BEWUSST keine Mail raus — auch nicht an den Principal
 * Organist: wer nicht eingeteilt ist, soll auch keine Noten bekommen.
 */
function collectOrganistEmailsForServices(services, allBenutzer) {
    const ids = new Set();
    for (const s of (services || [])) {
        const oid = s?.OrganistID ?? s?.fields?.OrganistID;
        if (oid) ids.add(String(oid));
    }
    const emails = [];
    for (const id of ids) {
        const u = (allBenutzer || []).find(b => {
            const bid = b.fields?.BenutzerID ?? b.BenutzerID ?? b.fields?.id ?? b.id;
            return String(bid) === id;
        });
        const mail = (u?.fields?.Email ?? u?.Email ?? '').trim();
        if (mail && !emails.some(e => e.toLowerCase() === mail.toLowerCase())) emails.push(mail);
    }
    return withoutSender(emails);
}

/**
 * Schickt dem Organisten (bzw. allen Organisten des Wochenendes) das Organist-Paket — nicht als
 * Anhang, sondern als Link mit Token. Das Token haengt am Datum des Dienstes und verfaellt nach
 * dem Messtag; bis dahin laedt der Organist die Noten ohne Anmeldung.
 * Laeuft OHNE eigenen Dialog: ein Klick auf „PDF for Musicians" bedient Kantoren UND Organist.
 */
async function sendOrganistScoreMail({ fullServiceRecord, weekendServices, benutzerData, context }) {
    const emails = collectOrganistEmailsForServices(weekendServices, benutzerData);
    if (!emails.length) {
        logger.info('[OrganistMail] Kein Organist am Dienst eingeteilt — keine Mail');
        return false;
    }

    const sid = fullServiceRecord.id ?? fullServiceRecord.fields?.id;
    let link = '';
    try {
        const res = await fetch(`/api/occasion-files.php?dienste_id=${encodeURIComponent(sid)}`, { credentials: 'same-origin' });
        const d = await res.json().catch(() => ({}));
        const score = (d.serviceScores || []).find(x => String(x.role) === 'organist');
        if (score?.tokenUrl) link = window.location.origin + score.tokenUrl;
    } catch (e) {
        logger.warn('[OrganistMail] Link auf Organist.pdf nicht ermittelbar', e);
    }
    if (!link) {
        logger.warn('[OrganistMail] Organist.pdf liegt noch nicht vor — Mail nicht verschickt');
        return false;
    }

    const templateId = resolveTemplateId(context, 'mass_organist');
    const { subject, bodyHtml } = buildMassOrganistEmailBody(fullServiceRecord, weekendServices, benutzerData, templateId);
    const body = `${bodyHtml}`
        + `<p><a href="${link}">Download your music (Organist)</a><br>`
        + `<span style="font-size:12px;color:#666666">This link works until the day of the service.</span></p>`;

    const res = await fetch('/api/mail-send.php', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
            kantorEmails: emails,
            kantorEmail: emails.join(','),
            emailSubject: subject,
            emailBodyHtml: body,
            emailBodyText: body.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
            StatusHook: 'OnlyMail',
            DienstID: sid
        })
    });
    if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new Error(d.error || `HTTP ${res.status}`);
    }
    notify.success(`Organist notified: ${emails.join(', ')}`);
    return true;
}

/**
 * Setzt „Music sent" fuer ALLE Dienste des Wochenendes und meldet es der Services-Liste,
 * damit die Spalte Status sofort umspringt (gleiche Seite, gleicher Tab).
 */
async function markMusicSentForServices(services) {
    const ids = (services || []).map(s => s.id ?? s.fields?.id).filter(Boolean);
    if (!ids.length) return;
    const status = 'Music sent';
    for (const id of ids) {
        try {
            const res = await fetch(`/api/db-proxy.php?table=Dienste&id=${encodeURIComponent(id)}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'same-origin',
                body: JSON.stringify({ fields: { Status: status } })
            });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            dataService.updateLocalRecord('Dienste', id, { Status: status });
        } catch (e) {
            logger.warn('[CantorEmail] Status „Music sent" nicht gesetzt fuer Dienst ' + id, e);
        }
    }
    window.dispatchEvent(new CustomEvent('dienste-status-updated', { detail: { ids, status } }));
}

// ============================================================
// TEMPLATE CONTEXT RESOLUTION
// ============================================================

/**
 * Resolves a template ID from an email context via AppConfig mapping.
 * e.g. context="mass_cantor" → looks up email_context_mass_cantor → returns "cantor"
 * @param {string} context - Email context ID (e.g. "mass_cantor", "school_organist")
 * @param {string} defaultTemplateId - Fallback template ID if no mapping exists
 * @returns {string} The resolved template ID
 */
export function resolveTemplateId(context, defaultTemplateId) {
    if (!context) return defaultTemplateId;
    return configService.get(`email_context_${context}`, defaultTemplateId);
}

// ============================================================
// EMAIL BODY BUILDERS
// ============================================================

function buildCantorEmailBody(service, weekendServices, allBenutzer, templateId = 'cantor') {
    const feast = service.fields?.Feast ?? service.Feast ?? 'N/A';
    const fullDate = formatDate(service.fields?.Datum ?? service.Datum, {
        weekday: 'long',
        month: 'long',
        day: 'numeric',
        year: 'numeric'
    });

    // Build cantor schedule list
    let kantorSchedule = '';
    if (weekendServices && weekendServices.length > 0) {
        const sorted = [...weekendServices].sort((a, b) => {
            const dateA = a.fields?.Datum ?? a.Datum;
            const dateB = b.fields?.Datum ?? b.Datum;
            const dateCompare = dateA.localeCompare(dateB);
            if (dateCompare !== 0) return dateCompare;
            const timeA = a.fields?.Uhrzeit ?? a.Uhrzeit ?? '';
            const timeB = b.fields?.Uhrzeit ?? b.Uhrzeit ?? '';
            return timeA.localeCompare(timeB);
        });

        kantorSchedule = '<ul style="margin: 10px 0; padding-left: 20px;">';
        for (const svc of sorted) {
            const datum = svc.fields?.Datum ?? svc.Datum;
            const zeit = svc.fields?.Uhrzeit ?? svc.Uhrzeit;
            const benutzerId = svc.fields?.BenutzerID ?? svc.BenutzerID;
            const dayStr = formatDate(datum);
            const time = formatTime(zeit);

            let cantorName = 'TBD';
            if (benutzerId) {
                const benutzer = allBenutzer.find(b => {
                    const id = b.fields?.BenutzerID ?? b.BenutzerID ?? b.fields?.id ?? b.id;
                    return String(id) === String(benutzerId);
                });
                if (benutzer) {
                    const vorname = benutzer.fields?.Vorname ?? benutzer.Vorname ?? '';
                    const nachname = benutzer.fields?.Nachname ?? benutzer.Nachname ?? '';
                    cantorName = `${vorname} ${nachname}`.trim() || 'TBD';
                }
            }
            kantorSchedule += `<li style="margin: 5px 0;"><strong>${dayStr}, ${time}:</strong> ${cantorName}</li>`;
        }
        kantorSchedule += '</ul>';
    }

    const greeting = weekendServices.length > 1 ? 'Dear Cantors,' : 'Dear Cantor,';
    // {cantorFirstName}: Vorname des Kantors dieses Dienstes (Hochzeit/Beerdigung: „Hi Kellee,")
    const cantorId = service.fields?.BenutzerID ?? service.BenutzerID;
    const cantorUser = cantorId ? allBenutzer.find(b => String(b.fields?.BenutzerID ?? b.BenutzerID ?? b.fields?.id ?? b.id) === String(cantorId)) : null;
    const cantorFirstName = String(cantorUser?.fields?.Vorname ?? cantorUser?.Vorname ?? '').trim() || 'Cantor';

    // Email templates from AppConfig (with fallback defaults)
    // templateId allows different contexts (mass, wedding, funeral) to use different templates
    const subjectTemplate = configService.get(`email_${templateId}_subject`, 'Music for {feast} - {serviceDate}');
    const bodyTemplate = configService.get(`email_${templateId}_body`,
        `{greeting}<br><br>Please find attached the music for the upcoming services:<br><br><strong>Cantor Schedule for this weekend:</strong><br><strong>Feast:</strong> {feast}<br>{kantorSchedule}<br>Please review the attached PDFs and let me know if you have any questions.<br><br>Best regards,<br>{userName}`);

    // Replace placeholders
    const replacements = {
        '{greeting}': greeting,
        '{cantorFirstName}': cantorFirstName,
        '{feast}': feast,
        '{serviceDate}': fullDate,
        '{kantorSchedule}': kantorSchedule,
        '{userName}': getSignatureName()
    };

    return {
        subject: replacePlaceholders(subjectTemplate, replacements),
        bodyHtml: replacePlaceholders(bodyTemplate, replacements)
    };
}

function buildOrganistEmailBody(service, templateId = 'organist') {
    const feast = service.fields?.Feast ?? service.Feast ?? SCHOOL_MASS_TITLE;
    const dateStr = formatDate(service.fields?.Datum ?? service.Datum, { weekday: 'long', month: 'long', day: 'numeric' });
    const timeStr = formatTime(service.fields?.Uhrzeit ?? service.Uhrzeit);

    // Email templates from AppConfig (with fallback defaults)
    // templateId allows different contexts to use different templates
    const subjectTemplate = configService.get(`email_${templateId}_subject`, 'School Mass Music - {serviceDate}');
    const bodyTemplate = configService.get(`email_${templateId}_body`,
        `Dear Organist,<br><br>Please find attached the music for the upcoming School Mass:<br><br><ul style="margin: 10px 0; padding-left: 20px;"><li style="margin: 5px 0;"><strong>Date:</strong> {serviceDate}</li><li style="margin: 5px 0;"><strong>Time:</strong> {serviceTime}</li><li style="margin: 5px 0;"><strong>Occasion:</strong> {feast}</li></ul><br>Please review the attached PDFs and let me know if you have any questions.<br><br>Best regards,<br>{userName}`);

    // Replace placeholders
    // {greeting} fehlte hier — die gespeicherte Vorlage beginnt damit, also stand in jeder
    // Organisten-Mail woertlich „{greeting}" statt einer Anrede.
    const replacements = {
        '{greeting}': 'Dear Organist,',
        '{serviceDate}': dateStr,
        '{serviceTime}': timeStr,
        '{feast}': feast,
        '{userName}': getSignatureName()
    };

    return {
        subject: replacePlaceholders(subjectTemplate, replacements),
        bodyHtml: replacePlaceholders(bodyTemplate, replacements)
    };
}

// ============================================================
// ONE & DONE CHOIR EMAIL
// ============================================================

export function buildOneAndDoneEmailBody(service, musicFields, worksData, composerData) {
    const datum = service?.fields?.Datum ?? service?.Datum ?? '';
    const uhrzeit = service?.fields?.Uhrzeit ?? service?.Uhrzeit ?? '';
    const warmUp = service?.fields?.WarmUp ?? service?.WarmUp ?? '';

    const dateFormatted = formatDate(datum, { weekday: 'long', month: 'long', day: 'numeric' });

    // Format times with a.m./p.m. dots
    function fmtTime(t) {
        if (!t) return 'TBD';
        const [h, m] = t.split(':').map(Number);
        const p = h >= 12 ? 'p.m.' : 'a.m.';
        const h12 = h % 12 || 12;
        return m === 0 ? `${h12} ${p}` : `${h12}:${String(m).padStart(2, '0')} ${p}`;
    }

    const massTime = fmtTime(uhrzeit);
    const warmUpTime = fmtTime(warmUp);

    // Resolve piece title + composer
    function resolvePiece(fieldKey) {
        const dbKey = musicFields[fieldKey]?.dbKey || fieldKey;
        const worksId = service[dbKey] ?? service?.fields?.[dbKey];
        if (!worksId) return null;

        const work = (worksData || []).find(w => String(w.WorksID || w.Id || w.id) === String(worksId));
        const title = work?.Title || work?.fields?.Title || '';
        if (!title) return null;

        let composer = '';
        const composerId = work?.ComposerID || work?.fields?.ComposerID;
        if (composerId) {
            const c = (composerData || []).find(x => String(x.ComposerID) === String(composerId));
            if (c) {
                const last = (c.LastName || '').trim();
                const first = (c.FirstName || '').trim();
                composer = last && first && last !== 'Anonymous' ? `${first} ${last}` : last || first || '';
            }
        }
        return { title, composer };
    }

    const piece1 = resolvePiece('HymnOffertory');
    const piece2 = resolvePiece('PostCommunionAnthem');

    const adminEmail = configService.get('admin_email', '');

    // Build pieces list as a bullet list (Offertory + choir piece after Communion, if any)
    const pieceItems = [];
    if (piece1) pieceItems.push(`<li>${piece1.title}${piece1.composer ? ` by ${piece1.composer}` : ''}</li>`);
    if (piece2) pieceItems.push(`<li>${piece2.title}${piece2.composer ? ` by ${piece2.composer}` : ''}</li>`);
    const piecesHtml = pieceItems.length ? `<ul>${pieceItems.join('')}</ul>` : '';

    const subjectTemplate = configService.get('email_oneanddone_subject', 'One & Done Choir \u2013 {date}');
    const bodyTemplate = configService.get('email_oneanddone_body',
        `Dear all,<br><br>` +
        `Whether you’re a regular choir member, a cantor, someone who loves to sing, or simply curious — this invitation is for you!<br>` +
        `On {date}, we’ll be launching our One and Done Choir here at ${configService.get('church_name', 'St. Ignatius')} — and everyone is welcome.<br><br>` +
        `<strong>What is the One and Done Choir?</strong><br>` +
        `It\u2019s a simple and joyful concept:<br>` +
        `We meet once to rehearse together, and then sing once during Mass \u2014 all in the same morning. No weekly commitment, no pressure. Just the joy of singing with others in a welcoming, relaxed environment.<br><br>` +
        `This time, we\u2019ll be singing (among others):<br>` +
        `{pieces}` +
        `<strong>Details:</strong><br>` +
        `\uD83D\uDDD3 {date}<br>` +
        `\uD83C\uDFB5 Rehearsal/Warm-up at {warmUpTime} (right after the early Mass, upstairs at the organ in the choir loft)<br>` +
        `\uD83C\uDFB6 Singing during Mass at {massTime}<br><br>` +
        `Bring your voice, your energy, and \u2014 if you\u2019d like \u2014 a friend or two! Beginners are just as welcome as seasoned singers.<br><br>` +
        `If you have any questions or want to let me know you\u2019re planning to come, feel free to email me at:<br>` +
        `\uD83D\uDCE7 {adminEmail}<br>` +
        `But you\u2019re also more than welcome to just show up \u2014 no RSVP required.<br><br>` +
        `Looking forward to making music together,<br>Warm regards,<br>{directorName}`
    );

    const replacements = {
        '{date}': dateFormatted,
        '{pieces}': piecesHtml,
        '{warmUpTime}': warmUpTime,
        '{massTime}': massTime,
        '{adminEmail}': adminEmail,
        '{directorName}': configService.get('music_director_name', '')
    };

    return {
        subject: replacePlaceholders(subjectTemplate, replacements),
        bodyHtml: replacePlaceholders(bodyTemplate, replacements)
    };
}

// ============================================================
// PDF COLLECTION
// ============================================================

/** Seitenbereich eines Werks („2-5“, leer = ganze Datei) aus dem Works-Cache. */
function workPageRange(worksId) {
    const w = (dataService.get('Works') || []).find(x => String(x.id ?? x.fields?.WorksID ?? x.WorksID) === String(worksId));
    const f = w?.fields || w || {};
    const ps = Number(f.PageStart) || 0, pe = Number(f.PageEnd) || 0;
    return ps > 0 ? `${ps}-${pe || 'end'}` : '';
}

/** Reihenfolge der Mappe: Lessons and Carols folgt dem Layout (Lesung für Lesung), sonst EMAIL_PDF_ORDER. */
function pdfOrderFor(musicFields) {
    return Object.values(musicFields || {}).some(d => d?.layoutOrder) ? Object.keys(musicFields) : EMAIL_PDF_ORDER;
}

function collectPdfUrls(musicFields, fullServiceRecord, filesIndex, options = {}) {
    const { includeMassParts = true, includeChoirSettings = false, includeChoirPiece = true,
            includeChildrenDismissal = true, includeOciaDismissal = true } = options;
    const pdfUrls = [];
    const pdfItems = [];
    let idx = 1;

    // Hilfs-Funktion: ein Field-Eintrag → ggf. PDF-URLs + Items pushen
    // (kann mehrere Files zurückliefern, z.B. Melodie + Chorsatz bei "Choir Parts")
    const tryAddField = (fieldKey, fieldDef) => {
        const dbKey = fieldDef?.dbKey;
        if (!dbKey) return;
        let worksId = fullServiceRecord[dbKey] ?? fullServiceRecord.fields?.[dbKey];
        if (!worksId) return;
        // Mystery of Faith „spoken“ (-1): statt nichts kommt das Textblatt (℣ The mystery of faith / ℟ Save us …)
        // in jede Mappe, damit die Musiker den Ruf im Ablauf vor sich haben (28.11.2026). Werk per AppConfig.
        if (fieldKey === 'MysteryOfFaith' && Number(worksId) === -1) {
            worksId = Number(configService.get('spoken_mystery_work_id', 0)) || 0;
            if (!worksId) return;
        }
        const isAcclamation = isAcclamationField(fieldKey, fieldDef);
        const fileInfos = pickFileInfosForWork(worksId, filesIndex, fieldKey, includeChoirSettings, isAcclamation, options.version || '');
        if (!fileInfos.length) {
            console.warn(`[PDF] ${fieldKey} (worksId=${worksId}, dbKey=${dbKey}) → NO FILE FOUND`);
            return;
        }
        console.info(`[PDF] ${fieldKey} (worksId=${worksId}): ${fileInfos.length} Datei(en) angehängt →`, fileInfos.map(f => f?.fields?.FileName ?? f?.FileName).join(' | '));
        for (const fileInfo of fileInfos) {
            const filePath = fileInfo?.fields?.FilePath ?? fileInfo?.FilePath;
            if (!filePath) continue;
            // Dieselbe Datei nur einmal je Mappe: ein Piano/Organ-Heft der ganzen Messe haengt an
            // Gloria, Holy, Lamb … — es steht dann einmal an der ersten Stelle. Haben die Teile aber
            // eigene Seitenbereiche (Works.PageStart/PageEnd, download.php schneidet sie aus), ist jeder
            // Bereich ein eigenes Stück (04.10.2026: sonst kam nur das Gloria in die Organisten-Mappe).
            const baseName = String(filePath).split('/').pop();
            const pageKey = baseName + '#' + workPageRange(worksId);
            if (pdfItems.some(it => it.pageKey === pageKey)) continue;
            const url = makeAutomationDownloadUrl(worksId, filePath);
            pdfUrls.push(url);
            pdfItems.push({
                order: idx++,
                section: fieldKey,
                worksId: String(worksId),
                file: String(filePath).split('/').pop(),
                pageKey,
                fileType: String(fileInfo?.fields?.FileTypes ?? fileInfo?.FileTypes ?? fileInfo?.fields?.FileType ?? fileInfo?.FileType ?? ''),
                url
            });
        }
    };

    // Dismissals indexieren + Anker-Map (Children's nach Gloria, OCIA nach Alleluia)
    const dismissalByKind = { children: null, ocia: null };
    for (const [fieldKey, fieldDef] of Object.entries(musicFields)) {
        if (!fieldDef?.isDismissal) continue;
        const dbKey = fieldDef.dbKey || '';
        const kind = dbKey.startsWith('OCIA') ? 'ocia' : 'children';
        dismissalByKind[kind] = { fieldKey, fieldDef };
    }
    // Dismissals lassen sich fürs Choir-Paket einzeln abschalten (Settings) — hier einmal
    // entfernen, dann greift es sowohl beim Einschub als auch im Fallback am Listenende.
    if (!includeChildrenDismissal) dismissalByKind.children = null;
    if (!includeOciaDismissal) dismissalByKind.ocia = null;

    const INSERT_AFTER = { Gloria: 'children', Alleluia: 'ocia' };

    for (const fieldKey of pdfOrderFor(musicFields)) {
        // Nur das Stück dieses Slots auslassen — der Dismissal-Einschub an diesem Anker läuft
        // TROTZDEM. Sonst rutscht z.B. das Children's Dismissal ans Ende der Mappe, sobald sein
        // Anker (Gloria) wegfällt, weil die Akklamationen im Choir-Paket abgeschaltet sind.
        // Chorstueck-Schalter der Choir-Mappe: das Chorwerk im Offertory (und das Chorstueck nach der
        // Kommunion) weglassen; ein Hymn Tune im Offertory bleibt.
        const skipSlot = !!options.excludedFields?.includes(fieldKey)
            || (!includeMassParts && isAcclamationField(fieldKey, musicFields[fieldKey]))
            || (!includeChoirPiece && (fieldKey === 'PostCommunionAnthem'
                || (fieldKey === 'HymnOffertory' && wkIsChoirWork(fullServiceRecord[musicFields[fieldKey]?.dbKey || 'Offertory'] ?? fullServiceRecord.fields?.[musicFields[fieldKey]?.dbKey || 'Offertory']))));
        if (!skipSlot) tryAddField(fieldKey, musicFields[fieldKey]);

        const insertKind = INSERT_AFTER[fieldKey];
        if (insertKind && dismissalByKind[insertKind]) {
            tryAddField(dismissalByKind[insertKind].fieldKey, dismissalByKind[insertKind].fieldDef);
            dismissalByKind[insertKind] = null;
        }
    }
    // Fallback: falls Anker-Field nicht im Layout, am Ende anhängen
    for (const kind of ['children', 'ocia']) {
        if (dismissalByKind[kind]) {
            tryAddField(dismissalByKind[kind].fieldKey, dismissalByKind[kind].fieldDef);
        }
    }

    return { pdfUrls, pdfItems };
}

// ============================================================
// MAIN FUNCTIONS
// ============================================================

/**
 * Bereitet Email an Kantoren vor (Standard-Services, Funerals, Weddings)
 * @param {Object} currentService - Service object
 * @param {Object} musicFields - Music field definitions
 * @param {Object} fullServiceRecord - Full service record
 * @param {Object} [options={}] - Options with optional context for template resolution
 */
export async function prepareAndShowCantorEmail(currentService, musicFields, fullServiceRecord, options = {}) {
    const progress = typeof options.onProgress === 'function' ? options.onProgress : () => {};
    try {
        // OLQA-Wochenende: eine Mappe pro Messe, jeder Musiker bekommt seine Messen (siehe unten)
        if (!options.emailOptions && !currentService.__emailOptions
            && await wkPrepareMusicians(currentService, musicFields, fullServiceRecord, options, progress)) return;

        progress('Loading music data…', 10);
        const emailOptions = options.emailOptions || currentService.__emailOptions || {
            ...pdfContentFlags('cantor'),                       // Cantor bekommt IMMER alles (Settings gelten nur für Choir)
            includeChoirSettings: false,
            version: 'cantor',                                  // Cantor-Mail = Melodie-Version (V1)
            excludedFields: [...NO_PROCESSION_FIELDS]           // nie im Cantor-PDF (Orgel-Ein-/Auszug, Bride)
        };

        const [diensteData, filesData, benutzerData, worksData, composerData, fileTypesData, serviceChoirsData, choirsData] = await Promise.all([
            dataService.load('Dienste'),
            dataService.load('Files', true),   // forceRefresh: garantiert frische File-Daten (evtl. heute hochgeladene Chorsätze/Melodien)
            dataService.load('Benutzer'),
            dataService.load('Works'),
            dataService.load('Composer'),
            dataService.load('FileTypes'),
            dataService.load('ServiceChoirs'),
            dataService.load('Choirs')
        ]);
        const choirDiensteIds = buildChoirServiceIds(serviceChoirsData);

        const filesIndex = buildFilesIndex(filesData, fileTypesData);
        logger.info('[CantorEmail] Files geladen:', (filesData || []).length, 'Einträge,', filesIndex.size, 'indexierte Keys');
        const weekendServices = getWeekendServices(fullServiceRecord, diensteData);
        const benutzerEmails = collectCantorEmails(weekendServices, benutzerData || []);

        if (benutzerEmails.length === 0) throw new Error('No emails found');

        // Determine email template and build body
        const emailTemplate = emailOptions.emailTemplate || 'cantor';
        let subject, bodyHtml;

        if (emailTemplate === 'oneanddone') {
            ({ subject, bodyHtml } = buildOneAndDoneEmailBody(fullServiceRecord, musicFields, worksData, composerData));
        } else {
            const templateId = resolveTemplateId(options.context, 'cantor');
            ({ subject, bodyHtml } = buildCantorEmailBody(fullServiceRecord, weekendServices, benutzerData || [], templateId));
        }
        const { pdfUrls, pdfItems } = collectPdfUrls(musicFields, fullServiceRecord, filesIndex, emailOptions);

        // Generate Title-Page PDF and insert as first item (if enabled)
        progress('Building overview sheet…', 30);
        let titleBase64 = '';
        if (emailOptions.includeTitlePage !== false) {
            try {
                const { blob } = await generateServiceTitlePdf(
                    fullServiceRecord, weekendServices, musicFields,
                    worksData, benutzerData, composerData, { role: 'cantor' }
                );
                // Als Base64 direkt an die Mail hängen (mail-send `pdfFile`), NICHT als temp-URL
                // hochladen + per HTTP nachladen — das konnte 404en („Anhang konnte nicht geladen werden").
                titleBase64 = await blobToBase64(blob);
            } catch (titleErr) {
                logger.warn('Title PDF generation failed, continuing without it', titleErr);
            }
        }

        // Ein Klick, zwei Mails: die Organisten-Mail braucht das fertige Organist.pdf UND den
        // erfolgten Kantoren-Versand. Beide Ereignisse koennen in beliebiger Reihenfolge
        // eintreffen (Erzeugung laeuft im Hintergrund, der Nutzer liest die Mail erst durch),
        // darum ein Tor statt Warten oder Pollen.
        let scoresReady = false;
        let cantorMailSent = false;
        let organistMailDone = false;
        let organistWanted = true;      // Haekchen im Mail-Fenster (Vorschau der zweiten Mail)
        const maybeSendOrganistMail = async () => {
            if (organistMailDone || !cantorMailSent || !scoresReady || !organistWanted) return;
            organistMailDone = true;
            try {
                // Eigener Kontext fuer die Organisten-Vorlage: „mass_cantor" → „mass_organist".
                // Ohne das zoege die Organisten-Mail die KANTOREN-Vorlage.
                const organistContext = String(options.context || '').replace(/_cantor$/, '_organist');
                await sendOrganistScoreMail({ fullServiceRecord, weekendServices, benutzerData, context: organistContext });
            } catch (e) {
                organistMailDone = false;   // erneuter Versuch beim naechsten Auslöser
                logger.warn('[OrganistMail] fehlgeschlagen', e);
                notify.error('Organist mail failed: ' + e.message);
            }
        };

        // ── Rollen-Versionen Choir + Organist generieren & als ServiceScores ablegen ──
        // (Cantor/V1 wird vom Mail-Versand selbst als ServiceScores 'cantor' persistiert.)
        try {
            const weekendIds = (weekendServices || []).map(s => s.id ?? s.fields?.id).filter(Boolean);

            const buildItems = (version, excluded) => {
                const { pdfItems: its } = collectPdfUrls(musicFields, fullServiceRecord, filesIndex, {
                    ...pdfContentFlags(version, choirIdsFor(weekendIds, serviceChoirsData)),   // Choir-Einstellungen je Chor
                    includeChoirSettings: version !== 'cantor', version, excludedFields: excluded
                });
                return its.filter(it => it.worksId && it.file).map(it => ({ worksId: Number(it.worksId), file: it.file,
                    ...(hasPosture(version) && choirPosture(it.section, it.worksId) ? { posture: choirPosture(it.section, it.worksId) } : {}) }));
            };

            // Choir = wie Organist (Chorsätze), nur ohne Ein-/Auszug — nur wenn ein Chor eingeteilt ist.
            // Eigenes Übersichtsblatt je Rolle — die Unterzeile nennt den Empfänger.
            const titleForRole = async (role) => {
                try {
                    const { blob } = await generateServiceTitlePdf(
                        fullServiceRecord, weekendServices, musicFields,
                        worksData, benutzerData, composerData, { role }
                    );
                    return await blobToBase64(blob);
                } catch (e) {
                    logger.warn(`Title PDF (${role}) failed, continuing without it`, e);
                    return '';
                }
            };

            const versions = [];
            if (weekendIds.some(id => choirDiensteIds.has(String(id)))) {
                versions.push({ role: 'choir', fileName: 'Choir.pdf', title: await titleForRole('choir'), items: buildItems('choir', NO_PROCESSION_FIELDS) });
                versions.push({ role: 'guest', fileName: GUEST_FILE, title: await titleForRole('guest'), items: buildItems('guest', NO_PROCESSION_FIELDS) });
            }
            versions.push({ role: 'organist', fileName: 'Organist.pdf', title: await titleForRole('organist'), items: buildItems('organist', []) });
            const odIds = oneAndDoneSundayIds(weekendServices, serviceChoirsData, choirsData);
            if (odIds.length) {
                versions.push({ role: 'oneanddone', fileName: 'One and Done Choir.pdf', title: await titleForRole('oneanddone'),
                    items: buildItems('oneanddone', ONEANDDONE_EXCLUDED_FIELDS), serviceIds: odIds });
            }

            if (weekendIds.length && versions.some(v => v.items.length)) {
                // IM HINTERGRUND generieren: Choir/Organist gehen NICHT per Mail raus (nur App/Web),
                // also NICHT darauf warten → das Mail-Modal öffnet sofort. Fehler nur loggen.
                fetch('/api/generate-service-scores.php', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
                    body: JSON.stringify({ serviceIds: weekendIds, versions })
                }).then(async (genRes) => {
                    const genData = await genRes.json().catch(() => ({}));
                    if (!genRes.ok) logger.warn('[CantorEmail] Versionen-Generierung HTTP', genRes.status, genData);
                    else {
                        logger.info('[CantorEmail] Choir/Organist-Versionen gespeichert:', genData.versions);
                        // Aufrufer benachrichtigen (z.B. Klammer-Zaehler im Dienst-Modal nachziehen) —
                        // die Hintergrund-Generierung ist erst JETZT fertig, lange nach dem Mail-Fenster.
                        try { await options.onScoresPersisted?.(genData); }
                        catch (cbErr) { logger.warn('[CantorEmail] onScoresPersisted fehlgeschlagen', cbErr); }
                        scoresReady = true;
                        await maybeSendOrganistMail();
                    }
                }).catch((e) => logger.warn('[CantorEmail] Choir/Organist-Versionen fehlgeschlagen', e));
            }
        } catch (genErr) {
            logger.warn('[CantorEmail] Choir/Organist-Versionen fehlgeschlagen', genErr);
        }

        // Festtags-Anhänge (anlass-gebunden, jährlich wiederkehrend) als PDF-Anhänge mitschicken.
        try {
            const wkIds = (weekendServices || []).map(s => s.id ?? s.fields?.id).filter(Boolean);
            if (wkIds.length) {
                const r = await fetch('/api/occasion-files.php?action=service_files&ids=' + encodeURIComponent(wkIds.join(',')), { credentials: 'same-origin' });
                const d = await r.json();
                const origin = window.location.origin.replace(/\/$/, '');
                for (const f of (d.files || [])) {
                    const url = `${origin}/src/server/download_for_automation.php?occFile=${f.id}&token=%%TOKEN%%`;
                    pdfUrls.push(url);
                    pdfItems.push({ order: 900, section: 'OccasionAttachment', url });
                }
            }
        } catch (e) { logger.warn('[CantorEmail] Festtags-Anhänge übersprungen', e); }

        // NEU: dienstName erstellen aus Datum + Feast
        const dienstName = buildDienstName(fullServiceRecord);

        // Keine automatische Kopie an den Musikdirektor mehr (Nutzerwunsch 08.10.2026) —
        // nur options.alsoNotify ergänzt noch ausdrücklich einen Empfänger.
        const ccEmail = (options.alsoNotify || '').trim();
        if (ccEmail && !benutzerEmails.some(e => e.toLowerCase() === ccEmail.toLowerCase())) {
            benutzerEmails.push(ccEmail);
        }

        const recipients = benutzerEmails.map(email => {
            const benutzer = (benutzerData || []).find(b => {
                const e = b.fields?.Email ?? b.Email;
                return e && e.trim().toLowerCase() === email.toLowerCase();
            });
            let name = email;
            if (benutzer) {
                const vorname = benutzer.fields?.Vorname ?? benutzer.Vorname ?? '';
                const nachname = benutzer.fields?.Nachname ?? benutzer.Name ?? '';
                name = `${vorname} ${nachname}`.trim() || email;
            }
            return { name, email };
        });
        
        // Vorschau der zweiten Mail: wer bekommt sie, mit welchem Betreff und Text. Der
        // Download-Link entsteht erst beim Versand (er braucht das fertige PDF), darum hier
        // nur der Hinweis darauf.
        let organistPreview = null;
        const organistMailEmails = collectOrganistEmailsForServices(weekendServices, benutzerData);
        if (organistMailEmails.length) {
            const organistTplId = resolveTemplateId(
                String(options.context || '').replace(/_cantor$/, '_organist'), 'mass_organist');
            const organistMail = buildMassOrganistEmailBody(
                fullServiceRecord, weekendServices, benutzerData, organistTplId);
            const withNames = organistMailEmails.map(mail => {
                const b = (benutzerData || []).find(x => {
                    const e = x.fields?.Email ?? x.Email;
                    return e && e.trim().toLowerCase() === mail.toLowerCase();
                });
                const nm = b ? `${b.fields?.Vorname ?? b.Vorname ?? ''} ${b.fields?.Nachname ?? b.Nachname ?? ''}`.trim() : '';
                return nm ? `${nm} <${mail}>` : mail;
            });
            organistPreview = {
                label: 'Also send the organist package',
                recipientsText: withNames.join(', '),
                subject: organistMail.subject,
                bodyHtml: organistMail.bodyHtml,
                hint: 'Goes out as soon as the organist PDF is ready — with a download link that works until the day of the service.'
            };
        }

        progress('Opening email…', 92);
        await showEmailModal({
            secondary: organistPreview,
            subject,
            bodyText: bodyHtml,
            recipients,
            webhookUrl: getWebhookUrl(),
            // Nach dem erfolgreichen Versand: Status setzen, Liste auffrischen, Organist bedienen.
            onSent: async (payload, sendCtx) => {
                cantorMailSent = true;
                organistWanted = sendCtx?.secondaryEnabled !== false;
                await markMusicSentForServices(weekendServices);
                if (organistWanted) await maybeSendOrganistMail();
                else logger.info('[OrganistMail] im Mail-Fenster abgewaehlt — keine zweite Mail');
            },
            customData: {
                StatusHook: 'pdf',
                DienstID: currentService.id,
                // Alle Wochenend-Dienste: mail-send.php persistiert das gemergte
                // Kantor-PDF als ServiceScores für jeden davon (iPad-App)
                serviceIds: (weekendServices || []).map(s => s.id ?? s.fields?.id).filter(Boolean),
                dienstName,  // NEU: Für Make.com PDF Dateiname
                pdfFile: titleBase64 || '',     // Übersichtsblatt als Base64 → kommt zuerst, kann nicht 404en
                pdfUrls,
                pdfItems,
                includeMassParts: emailOptions.includeMassParts,
                includeChoirSettings: emailOptions.includeChoirSettings,
                includeChoirPiece: emailOptions.includeChoirPiece
            }
        });
    } catch (error) {
        logger.error('ServiceMailHelper Error', error);
        notify.error(error.message);
        throw error;
    }
}

/**
 * Erzeugt & speichert die rollenbasierten Noten-PDFs (Cantor + ggf. Choir + Organist)
 * DIREKT als ServiceScores — ohne das E-Mail-Modal zu öffnen. Überschreibt immer
 * (force=true), egal ob die Dateien schon existieren. Für den „Generate PDFs"-Button.
 *
 * @returns {Promise<{roles:string[], missing:string[], raw:object}>}
 */
export async function generateServiceScoresDirect(currentService, musicFields, fullServiceRecord, options = {}) {
    const progress = typeof options.onProgress === 'function' ? options.onProgress : () => {};

    // OLQA-Wochenende: alle Messen mit ihrer eigenen Musik
    const wk = await wkGenerateDirect(fullServiceRecord, musicFields, progress);
    if (wk) return wk;

    progress('Loading music data…', 10);
    const [diensteData, filesData, benutzerData, worksData, composerData, fileTypesData, serviceChoirsData, choirsData] = await Promise.all([
        dataService.load('Dienste'),
        dataService.load('Files', true),   // forceRefresh: frische File-Daten (evtl. heute hochgeladene Noten)
        dataService.load('Benutzer'),
        dataService.load('Works'),
        dataService.load('Composer'),
        dataService.load('FileTypes'),
        dataService.load('ServiceChoirs'),
        dataService.load('Choirs')
    ]);
    const choirDiensteIds = buildChoirServiceIds(serviceChoirsData);

    const filesIndex = buildFilesIndex(filesData, fileTypesData);
    const weekendServices = getWeekendServices(fullServiceRecord, diensteData);
    const weekendIds = (weekendServices || []).map(s => s.id ?? s.fields?.id).filter(Boolean);
    if (!weekendIds.length) throw new Error('No services found for this weekend');

    // Übersichtsblatt je Rolle (kommt in jeder Version zuerst). Die Unterzeile nennt den
    // Empfänger („Music for Cantors" / „… Organists" / „… the Choir"), deshalb ein eigenes
    // Blatt pro Paket statt einem gemeinsamen.
    progress('Building overview sheet…', 30);
    const titleForRole = async (role) => {
        try {
            const { blob } = await generateServiceTitlePdf(
                fullServiceRecord, weekendServices, musicFields, worksData, benutzerData, composerData, { role }
            );
            return await blobToBase64(blob);
        } catch (titleErr) {
            logger.warn(`Title PDF generation failed (${role}), continuing without it`, titleErr);
            return '';
        }
    };

    const buildItems = (version, excluded) => {
        const { pdfItems: its } = collectPdfUrls(musicFields, fullServiceRecord, filesIndex, {
            ...pdfContentFlags(version, choirIdsFor(weekendIds, serviceChoirsData)),   // Choir-Einstellungen je Chor
            includeChoirSettings: version !== 'cantor', version, excludedFields: excluded
        });
        return its.filter(it => it.worksId && it.file).map(it => ({ worksId: Number(it.worksId), file: it.file,
            ...(hasPosture(version) && choirPosture(it.section, it.worksId) ? { posture: choirPosture(it.section, it.worksId) } : {}) }));
    };

    // Dateinamen identisch zur Mail-/Hintergrund-Persistenz halten (Cantor.pdf via mail-send,
    // Choir.pdf/Organist.pdf via Hintergrund-Generierung) → kein doppelter ServiceScores-Eintrag.
    // Choir = wie Organist (Chorsätze), nur ohne Ein-/Auszug — nur wenn ein Chor eingeteilt ist.
    const versions = [];
    versions.push({ role: 'cantor', fileName: 'Cantor.pdf', title: await titleForRole('cantor'), items: buildItems('cantor', NO_PROCESSION_FIELDS) });
    if (weekendIds.some(id => choirDiensteIds.has(String(id)))) {
        versions.push({ role: 'choir', fileName: 'Choir.pdf', title: await titleForRole('choir'), items: buildItems('choir', NO_PROCESSION_FIELDS) });
        versions.push({ role: 'guest', fileName: GUEST_FILE, title: await titleForRole('guest'), items: buildItems('guest', NO_PROCESSION_FIELDS) });
    }
    // pieceOrder: Orgelstimmen der Orchesterstücke kommen serverseitig an ihre Stelle im Ablauf (Orgel = Organist, 15.12.2026)
    versions.push({ role: 'organist', fileName: 'Organist.pdf', title: await titleForRole('organist'), items: buildItems('organist', []),
        pieceOrder: servicePieces(musicFields, fullServiceRecord).map(p => p.worksId) });
    // One & Done Choir am Sonntag: wie Organist, aber ohne Prelude/Postlude — nur an den Diensten mit diesem Chor
    const odIds = oneAndDoneSundayIds(weekendServices, serviceChoirsData, choirsData);
    if (odIds.length) {
        versions.push({ role: 'oneanddone', fileName: 'One and Done Choir.pdf', title: await titleForRole('oneanddone'),
            items: buildItems('oneanddone', ONEANDDONE_EXCLUDED_FIELDS), serviceIds: odIds });
    }

    const usable = versions.filter(v => v.items.length);
    if (!usable.length) throw new Error('No sheet music found for this service');

    progress('Generating PDFs…', 60);
    const res = await fetch('/api/generate-service-scores.php', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
        body: JSON.stringify({ serviceIds: weekendIds, versions: usable, force: true })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);

    // Musiker-Mappen (eingetragene Instrumentalisten) dieses Dienstes
    try {
        const sid = fullServiceRecord.id ?? fullServiceRecord.fields?.id;
        // Orgel-Plätze bekommen zusätzlich die Noten der Organisten-Mappe (17.11.2026)
        if (sid) await buildMusicianParts(sid, servicePieces(musicFields, fullServiceRecord), (t) => progress(t, 90), buildItems('organist', []));
    } catch (err) { logger.warn('[Parts]', err); notify.warning(`Musician parts: ${err.message}`); }

    progress('Done', 100);
    const roles   = (data.versions || []).filter(v => (v.persisted || 0) > 0).map(v => v.role);
    const missing = [...new Set((data.versions || []).flatMap(v => v.missing || []))];
    logger.info('[GenerateScores] persisted roles:', roles, 'missing:', missing);
    return { roles, missing, raw: data };
}

/**
 * Bereitet Email an Organisten vor (School Services)
 * @param {Object} currentService - Service object
 * @param {Object} musicFields - Music field definitions
 * @param {Object} fullServiceRecord - Full service record
 * @param {Object} [options={}] - Options with optional context for template resolution
 */
export async function prepareAndShowOrganistEmail(currentService, musicFields, fullServiceRecord, options = {}) {
    try {
        const [filesData, benutzerData, fileTypesData, diensteData, worksData, composerData] = await Promise.all([
            dataService.load('Files', true),
            dataService.load('Benutzer'),
            dataService.load('FileTypes'),
            dataService.load('Dienste'),
            dataService.load('Works'),
            dataService.load('Composer')
        ]);

        const filesIndex = buildFilesIndex(filesData, fileTypesData);
        const organistEmails = collectOrganistEmails(benutzerData || []);

        if (organistEmails.length === 0) throw new Error('No Principal Organist configured. Please set one in Settings > Contacts.');

        // Resolve template via context mapping (e.g. "school_organist" → "organist")
        const templateId = resolveTemplateId(options.context, 'organist');
        const { subject, bodyHtml } = buildOrganistEmailBody(fullServiceRecord, templateId);
        // Dieselbe Dateiauswahl wie das Organist.pdf des Sonntagsdienstes (buildItems('organist')):
        // includeChoirSettings + version sind hier zwingend. Ohne sie fiel pickFileInfosForWork in
        // den Melodie-Zweig und der Organist bekam zu jedem Stueck nur die Melodiestimme statt des
        // Chorsatzes — die Begleitung fehlte also genau dort, wo er sie braucht.
        const { pdfUrls, pdfItems } = collectPdfUrls(musicFields, fullServiceRecord, filesIndex, {
            ...pdfContentFlags('organist'),   // Organist bekommt IMMER alles
            includeChoirSettings: true,       // Chorsatz statt Melodie (Fallback: Melodie)
            version: 'organist',
            excludedFields: []                // Ein-/Auszug bleiben drin — die spielt er selbst
        });

        // Übersichtsblatt — dieselbe Vorlage wie bei der Sonntagsmesse, damit der Organist
        // vorne den Ablauf mit Titel/Komponist/Nummer hat statt direkt im Notenstapel zu landen.
        // getWeekendServices liefert für einen Wochentags-Dienst genau diesen einen Dienst zurück,
        // die Sa/So-Bündelung greift also hier nicht.
        const titleServices = getWeekendServices(fullServiceRecord, diensteData);
        let titleBase64 = '';
        try {
            const { blob } = await generateServiceTitlePdf(
                fullServiceRecord, titleServices, musicFields, worksData, benutzerData, composerData,
                { role: 'organist' }
            );
            titleBase64 = await blobToBase64(blob);
        } catch (titleErr) {
            // Ohne Übersicht ist die Mail immer noch brauchbar — die Noten sind das Wichtige.
            logger.warn('[OrganistEmail] Übersichtsblatt fehlgeschlagen, Mail geht ohne', titleErr);
        }

        // NEU: dienstName erstellen aus Datum + Feast
        const dienstName = buildDienstName(fullServiceRecord);

        const recipients = organistEmails.map(email => {
            const benutzer = (benutzerData || []).find(b => {
                const e = b.fields?.Email ?? b.Email;
                return e && e.trim().toLowerCase() === email.toLowerCase();
            });
            let name = email;
            if (benutzer) {
                const vorname = benutzer.fields?.Vorname ?? benutzer.Vorname ?? '';
                const nachname = benutzer.fields?.Nachname ?? benutzer.Nachname ?? '';
                name = `${vorname} ${nachname}`.trim() || email;
            }
            return { name, email };
        });
        
        await showEmailModal({
            subject,
            bodyText: bodyHtml,
            recipients,
            webhookUrl: getWebhookUrl(),
            customData: {
                StatusHook: 'pdf',
                DienstID: currentService.id,
                dienstName,  // NEU: Für Make.com PDF Dateiname
                pdfFile: titleBase64 || '',     // Übersichtsblatt zuerst — als Base64, kann nicht 404en
                pdfUrls,
                pdfItems
            }
        });
    } catch (error) {
        logger.error('ServiceMailHelper (Organist) Error', error);
        notify.error(error.message);
        throw error;
    }
}

// ============================================================
// OLQA-WOCHENENDE: Mappen je Einheit
// ============================================================
// Am OLQA-Wochenende (Sa-Vigil + alle Sonntagsmessen, modules/Services/linked-mass.js) traegt die
// erste Messe den Plan (Master); jede Messe kann eigene Eintraege haben, Chorstuecke gehoeren der
// Chor-Messe, Dismissals nur der 8:30 (siehe ModalLayoutRenderer, wkShowMass).
//
// Die Messen bilden zwei feste Einheiten (WK_UNITS): Sa 5pm + So 10:15 + So 12pm und So 7am + 8:30
// + 5pm. Eine Einheit bekommt EINE Kantoren- und EINE Organisten-Mappe. Was nur fuer einen Teil der
// Messen gilt (Chorstueck der 10:15, Hymn Tune der Messen ohne Chor, Dismissals der 8:30, ein
// einzelnes anderes Stueck), steht mit in der Mappe und traegt einen roten Kasten „ONLY Sun 12pm"
// (api/generate-service-scores.php → scripts/pdftools/stamp-label.mjs). Weicht eine Messe in
// WK_SPLIT_AT oder mehr Positionen ab (Chorstueck/Offertory und Dismissals zaehlen nie), bekommt
// sie eine eigene Mappe. Choir-Mappen gibt es je Chor-/Ensemble-Messe. Jeder Kantor und Organist
// bekommt eine Mail mit einer Mappe pro Einheit, in der er eingetragen ist — sonst niemand.

// Feste Einheiten: Wochentag (0 = So, 6 = Sa) + Uhrzeit
const WK_UNITS = [['6 17:00', '0 10:15', '0 12:00'], ['0 07:00', '0 08:30', '0 17:00']];
// Ab so vielen abweichenden Positionen bekommt eine Messe eine eigene Mappe (Nutzerentscheid 29.09.2026)
const WK_SPLIT_AT = 2;
// Chorstuecke liegen immer an der Chor-Messe selbst (wie WK_OWN_ONLY_KEYS im Plan-Fenster). Das Offertory
// ist EIN Feld (Chor-Messe: eigener Eintrag).
const WK_CHOIR_ONLY_KEYS = ['PostCommunionAnthem'];
// Dismissals gibt es nur an der Messe, an der sie eingetragen sind (OLQA: 8:30)
const WK_OWN_ONLY_KEYS = ['ChildrenDismissalWorkID', 'OCIADismissalWorkID', 'ChildrenDismissal', 'OCIADismissal'];
// Was jede Messe selbst hat (auch leer) und nie vom Master erbt
const WK_PER_MASS_KEYS = ['id', 'Datum', 'Uhrzeit', 'EndTime', 'Status', 'BenutzerID', 'OrganistID', 'NoCantor', 'NoOrganist',
    'WithChoir', 'ServiceChoirs', 'Standalone', 'Baptism', 'WarmUp', 'Bemerkung', 'CantorStipend', 'OrganistStipend'];
// Groesser als das wird eine Kantoren-Mail nicht: statt Anhaengen dann Download-Links
const WK_MAX_ATTACH_BYTES = 18 * 1024 * 1024;

const wkRow = (r) => (r?.fields ? { ...r.fields, id: r.id ?? r.fields.id } : { ...(r || {}) });
const wkEmpty = (v) => v === null || v === undefined || v === '' || v === 0 || v === '0';
const wkDay = (r) => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][Math.max(0, weekdayOrNone(String(r.Datum || '').slice(0, 10)))];
const wkMassLabel = (r) => `${wkDay(r)} ${formatTime(r.Uhrzeit)}`;
// „Sat 5pm, Sun 10:15am, 12pm" — Tag nur beim Wechsel
const wkGroupLabel = (rows) => rows.map((r, i) => (i && wkDay(rows[i - 1]) === wkDay(r) ? formatTime(r.Uhrzeit) : wkMassLabel(r))).join(', ');
const wkFileName = (rows, role) => `${wkGroupLabel(rows)} - ${role}.pdf`.replace(/[^\w\-. ,]+/g, '_');

/**
 * Messen des OLQA-Wochenendes, dessen Master `record` ist — sonst null (dann gilt der bisherige
 * Ablauf). Gleiche Regeln wie die Messe-Leiste im Plan-Fenster (linked-mass.js → weekendMasses).
 */
async function olqaWeekendRows(record, diensteData) {
    const { weekendMasses } = await import('/modules/Services/linked-mass.js');
    const rows = (diensteData || []).map(wkRow);
    const shape = (r) => ({
        id: r.id, datum: String(r.Datum || '').slice(0, 10), uhrzeit: String(r.Uhrzeit || ''),
        typCode: Number(r.Auswahl), standalone: !!Number(r.Standalone || 0), withChoir: !!Number(r.WithChoir || 0)
    });
    const master = wkRow(record);
    const list = weekendMasses(shape(master), rows.map(shape));
    if (!list) return null;
    const byId = new Map(rows.map(r => [String(r.id), r]));
    return list.map(m => (String(m.id) === String(master.id) ? master : byId.get(String(m.id)))).filter(Boolean);
}

/** Musik, die in DIESER Messe erklingt: Master + eigene Eintraege, Chorstueck/Offertory je nach Chor. */
function wkEffectiveRecord(master, own, isMaster, hasChoir, musicFields) {
    const eff = { ...master };
    // 0 in einem Musikfeld der eigenen Zeile = hier bewusst leer (ModalLayoutRenderer wkSplitFields): nicht erben
    const musicKeys = new Set(Object.values(musicFields || {}).map(f => f?.dbKey).filter(Boolean));
    if (!isMaster) for (const [k, v] of Object.entries(own)) {
        if (musicKeys.has(k) && (v === 0 || v === '0')) eff[k] = null;
        else if (!wkEmpty(v)) eff[k] = v;
    }
    for (const k of WK_PER_MASS_KEYS) eff[k] = own[k] ?? null;
    for (const k of WK_OWN_ONLY_KEYS) eff[k] = own[k] ?? null;
    for (const k of WK_CHOIR_ONLY_KEYS) eff[k] = hasChoir ? (own[k] ?? null) : null;
    return eff;
}

/** Positionen, die zaehlen, wenn Messen verglichen werden (ohne Chorstueck/Offertory, ohne Dismissals). */
function wkCoreKeys(musicFields) {
    const skip = new Set([...WK_CHOIR_ONLY_KEYS, ...WK_OWN_ONLY_KEYS, musicFields?.HymnOffertory?.dbKey || 'Offertory']);
    return [...new Set(Object.values(musicFields || {}).filter(f => !f?.isDismissal).map(f => f?.dbKey).filter(k => k && !skip.has(k)))];
}

/**
 * Messen buendeln: die Messe, der die meisten anderen gleichen, ist Basis; wer von ihr in weniger als
 * WK_SPLIT_AT Positionen abweicht, kommt dazu. Mit dem Rest weiter, bis alle verteilt sind.
 */
function wkCluster(list, musicFields) {
    const keys = wkCoreKeys(musicFields);
    const diff = (a, b) => keys.reduce((n, k) => n + (String(a.eff[k] ?? '') !== String(b.eff[k] ?? '') ? 1 : 0), 0);
    const out = [];
    let rest = [...list];
    while (rest.length) {
        const near = (e) => rest.filter(x => diff(e, x) < WK_SPLIT_AT).length;
        const base = rest.reduce((best, e) => (near(e) > near(best) ? e : best), rest[0]);
        const together = rest.filter(e => e === base || diff(base, e) < WK_SPLIT_AT);
        out.push(together);
        rest = rest.filter(e => !together.includes(e));
    }
    const t = (e) => `${String(e.row.Datum).slice(0, 10)} ${e.row.Uhrzeit}`;
    return out.map(g => g.sort((a, b) => t(a).localeCompare(t(b)))).sort((a, b) => t(a[0]).localeCompare(t(b[0])));
}

/** Index der festen Einheit (WK_UNITS) einer Messe, -1 = keine. */
function wkUnitOf(e) {
    const k = `${weekdayOrNone(String(e.row.Datum).slice(0, 10))} ${String(e.row.Uhrzeit || '').slice(0, 5)}`;
    return WK_UNITS.findIndex(u => u.includes(k));
}

/**
 * Je Einheit buendeln (wkCluster); Messen ausserhalb der Einheiten bleiben allein.
 * Faellt KEINE Messe in eine Einheit — Festtag an einem Werktag (8.12.: Vorabendmesse + alle Messen des
 * Tages) —, gibt es keine Einheiten: dann bilden alle Messen zusammen eine, und nur wer in WK_SPLIT_AT+
 * Positionen abweicht, bekommt eine eigene Mappe.
 */
function wkClusterByUnit(entries, musicFields) {
    if (entries.length && entries.every(e => wkUnitOf(e) < 0)) return wkCluster(entries, musicFields);
    const groups = [];
    const buckets = new Map();
    for (const e of entries) {
        const u = wkUnitOf(e);
        if (u < 0) { groups.push([e]); continue; }
        if (!buckets.has(u)) buckets.set(u, []);
        buckets.get(u).push(e);
    }
    for (const list of buckets.values()) groups.push(...wkCluster(list, musicFields));
    const t = (e) => `${String(e.row.Datum).slice(0, 10)} ${e.row.Uhrzeit}`;
    return groups.sort((a, b) => t(a[0]).localeCompare(t(b[0])));
}

/**
 * Messen in Mappen-Gruppen aufteilen: je Einheit (WK_UNITS) die Messe als Basis, der die meisten
 * anderen gleichen; wer von ihr in WK_SPLIT_AT+ Positionen abweicht, wird eine eigene Gruppe.
 * Messen ausserhalb der Einheiten sind immer eigene Gruppen. → Array von Arrays (zeitlich sortiert)
 */
function wkBuildGroups(entries, musicFields) {
    return wkClusterByUnit(entries, musicFields);
}

/** Reihenfolge der Slots in der Mappe (wie collectPdfUrls: Dismissals nach Gloria bzw. Alleluia). */
function wkSectionRank(section, musicFields) {
    const def = musicFields?.[section];
    if (def?.isDismissal) {
        const anchor = String(def.dbKey || '').startsWith('OCIA') ? 'Alleluia' : 'Gloria';
        return EMAIL_PDF_ORDER.indexOf(anchor) + 0.5;
    }
    const i = pdfOrderFor(musicFields).indexOf(section);
    return i < 0 ? 999 : i;
}

/**
 * Gemeinsame Mappe einer Gruppe fuer eine Rolle: alle Stuecke aller Messen in liturgischer Folge,
 * jedes nur einmal; gilt ein Stueck nicht fuer alle Messen der Gruppe → stamp „ONLY …".
 */
function wkMergedItems(group, musicFields, filesIndex, version, excluded, flags = null) {
    const byKey = new Map();
    let seen = 0;
    for (const e of group) {
        const f = flags || pdfContentFlags(version);
        // Choir-Mappe ohne Chorstueck (Choir-Einstellung): das Chorwerk im Offertory weglassen, ein Hymn Tune bleibt
        const ex = (version === 'choir' && !f.includeChoirPiece && wkIsChoirWork(e.eff[musicFields?.HymnOffertory?.dbKey || 'Offertory']))
            ? [...excluded, 'HymnOffertory'] : excluded;
        const { pdfItems } = collectPdfUrls(musicFields, e.eff, filesIndex, {
            ...f, includeChoirSettings: version !== 'cantor', version, excludedFields: ex
        });
        for (const it of pdfItems) {
            if (!it.worksId || !it.file) continue;
            const key = `${it.section}|${it.worksId}|${it.file}`;
            if (!byKey.has(key)) byKey.set(key, { section: it.section, worksId: Number(it.worksId), file: it.file, masses: [], seen: seen++ });
            byKey.get(key).masses.push(e.row);
        }
    }
    return [...byKey.values()]
        .sort((a, b) => (wkSectionRank(a.section, musicFields) - wkSectionRank(b.section, musicFields)) || (a.seen - b.seen))
        .map(it => ({
            worksId: it.worksId, file: it.file,
            ...(group.length > 1 && it.masses.length < group.length ? { stamp: `ONLY ${wkGroupLabel(it.masses)}` } : {}),
            ...(hasPosture(version) && choirPosture(it.section, it.worksId) ? { posture: choirPosture(it.section, it.worksId) } : {})
        }));
}

/** Chorwerk? (Kategorie „Choir") — ein Hymn Tune im Offertory ist keins. */
function wkIsChoirWork(id) {
    if (wkEmpty(id)) return false;
    const cat = (dataService.get('Category') || []).find(c => String(c.fields?.Category ?? c.Category ?? '').toLowerCase() === 'choir');
    const w = (dataService.get('Works') || []).find(x => String(x.id ?? x.fields?.WorksID ?? x.WorksID) === String(id));
    const cid = w?.fields?.CategoryID ?? w?.CategoryID;
    return !!(cat && cid != null && String(cid) === String(cat.id ?? cat.fields?.id));
}

/** Choere eines Dienstes (ServiceChoirs). */
function wkChoirIds(serviceChoirsData, id) {
    return (serviceChoirsData || []).map(r => r.fields ?? r).filter(r => String(r.DiensteID) === String(id)).map(r => String(r.ChoirID));
}

/**
 * Choir-Mappen je Einheit — nur Messen mit gleichen Choir-PDF-Einstellungen (je Chor, Choir → Edit group)
 * kommen zusammen. → [{ entries, flags }]
 */
function wkChoirClusters(entries, musicFields, serviceChoirsData) {
    const byFlags = new Map();
    for (const e of entries.filter(x => x.hasChoir)) {
        const flags = choirPdfFlags(wkChoirIds(serviceChoirsData, e.row.id));
        const k = JSON.stringify(flags);
        if (!byFlags.has(k)) byFlags.set(k, { flags, list: [] });
        byFlags.get(k).list.push(e);
    }
    const out = [];
    for (const { flags, list } of byFlags.values()) for (const c of wkClusterByUnit(list, musicFields)) out.push({ entries: c, flags });
    const t = (e) => `${String(e.row.Datum).slice(0, 10)} ${e.row.Uhrzeit}`;
    return out.sort((a, b) => t(a.entries[0]).localeCompare(t(b.entries[0])));
}

/** Uebersichtsblatt der Gruppe: Slots mit verschiedenen Stuecken je Messe → eine Zeile je Stueck mit „ONLY …". */
function wkSlotVariants(group, musicFields) {
    if (group.length < 2) return {};
    const out = {};
    for (const def of Object.values(musicFields || {})) {
        const k = def?.dbKey;
        if (!k || out[k]) continue;
        const byVal = new Map();
        for (const e of group) {
            const v = e.eff[k];
            if (wkEmpty(v)) continue;
            if (!byVal.has(String(v))) byVal.set(String(v), { value: v, rows: [] });
            byVal.get(String(v)).rows.push(e.row);
        }
        const vals = [...byVal.values()];
        if (!vals.length || (vals.length === 1 && vals[0].rows.length === group.length)) continue;
        out[k] = vals.map(v => ({ value: v.value, note: v.rows.length < group.length ? `ONLY ${wkGroupLabel(v.rows)}` : '' }));
    }
    return out;
}

/**
 * Rollen-PDFs aller Gruppen erzeugen und an jeder Messe als ServiceScores ablegen.
 * @returns {Promise<{groups:Array<{entries,rows,ids,cantorPdf:string,roles:string[]}>, missing:string[]}>}
 */
/**
 * Musiker-Mappen (16.11.2026): Stücke einer Messe in Reihenfolge [{worksId, section}] — jedes Werk einmal,
 * unabhängig davon, ob es eine Kantor-/Organisten-Datei gibt (eine Messe kann nur Stimmen haben).
 */
function servicePieces(musicFields, rec) {
    const out = [], seen = new Set();
    for (const key of pdfOrderFor(musicFields)) {
        const def = musicFields?.[key];
        if (!def?.dbKey) continue;
        const id = Number(rec?.[def.dbKey] ?? rec?.fields?.[def.dbKey]);
        if (!(id > 0) || seen.has(id)) continue;
        seen.add(id);
        out.push({ worksId: id, section: def.label || key });
    }
    return out;
}

/**
 * Je eingetragenem Instrumentalisten eine PDF (Deckblatt + seine Stimmen) und die Übersicht Stücke × Instrumente
 * (api/ensemble-parts.php). In Schritten — der Proxy kappt nach 60 s: plan → je Musiker → finish (Übersicht, Aufräumen).
 */
async function buildMusicianParts(serviceId, pieces, progress = () => {}, organistItems = []) {
    const post = async (body) => {
        const r = await fetch('/api/ensemble-parts.php', {
            method: 'POST', credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': authService.getCsrfToken?.() || '' },
            body: JSON.stringify({ serviceId: Number(serviceId), pieces, organistItems: organistItems.map(it => ({ worksId: Number(it.worksId), file: it.file })), ...body })
        });
        const d = await r.json().catch(() => ({}));
        if (!r.ok || d.error) throw new Error(d.error || `HTTP ${r.status}`);
        return d;
    };
    const plan = await post({ step: 'plan' });
    const seats = plan.seats || [];
    if (!seats.length) { await post({ step: 'finish' }); return { made: [], without: [], missing: [] }; }
    const made = [], missing = [];
    for (const s of seats.filter(x => x.parts > 0)) {
        progress(`Parts for ${s.name} (${s.role})…`);
        const d = await post({ step: 'seat', idx: s.idx });
        made.push(...(d.musicians || [])); missing.push(...(d.missing || []));
    }
    await post({ step: 'finish' });
    return { made, without: seats.filter(x => !x.parts).map(x => `${x.name} (${x.role})`), missing };
}

async function wkGenerateAll(rows, master, musicFields, data, progress) {
    const { filesIndex, choirDiensteIds, benutzerData, worksData, composerData, serviceChoirsData, choirsData } = data;
    const odIds = new Set(oneAndDoneSundayIds(rows, serviceChoirsData, choirsData).map(String));
    const entries = rows.map(row => {
        const hasChoir = choirDiensteIds.has(String(row.id));
        return { row, hasChoir, eff: wkEffectiveRecord(master, row, String(row.id) === String(master.id), hasChoir, musicFields) };
    });
    const groups = wkBuildGroups(entries, musicFields).map(g => ({
        entries: g, rows: g.map(e => e.row), ids: g.map(e => e.row.id), cantorPdf: '', roles: []
    }));
    const missing = new Set();

    const fullSchedule = entries.map(e => e.eff);   // Kopf jedes Blatts: ALLE Messen mit Kantor + Organist
    const title = async (eff, schedule, role, slotVariants) => {
        try {
            const { blob } = await generateServiceTitlePdf(eff, schedule, musicFields, worksData, benutzerData, composerData, { role, slotVariants, fullSchedule });
            return await blobToBase64(blob);
        } catch (e) {
            logger.warn(`[Weekend] Title PDF (${role}) failed`, e);
            return '';
        }
    };
    const single = (e, version, excluded) => collectPdfUrls(musicFields, e.eff, filesIndex, {
        ...pdfContentFlags(version), includeChoirSettings: version !== 'cantor', version, excludedFields: excluded
    }).pdfItems.filter(it => it.worksId && it.file).map(it => ({ worksId: Number(it.worksId), file: it.file,
        ...(hasPosture(version) && choirPosture(it.section, it.worksId) ? { posture: choirPosture(it.section, it.worksId) } : {}) }));

    let i = 0;
    for (const g of groups) {
        progress(`Preparing ${wkGroupLabel(g.rows)}…`, 10 + Math.round(80 * i / groups.length));
        i++;
        const base = g.entries[0].eff;
        const schedule = g.entries.map(e => e.eff);
        const variants = wkSlotVariants(g.entries, musicFields);
        const versions = [
            { role: 'cantor', fileName: 'Cantor.pdf', items: wkMergedItems(g.entries, musicFields, filesIndex, 'cantor', NO_PROCESSION_FIELDS) },
            { role: 'organist', fileName: 'Organist.pdf', items: wkMergedItems(g.entries, musicFields, filesIndex, 'organist', []) }
        ];
        for (const v of versions) if (v.items.length) v.title = await title(base, schedule, v.role, variants);
        // One & Done: je Messe (Choir-Mappen entstehen unten ueber beide Einheiten)
        for (const e of g.entries) {
            if (odIds.has(String(e.row.id))) {
                const items = single(e, 'oneanddone', ONEANDDONE_EXCLUDED_FIELDS);
                if (items.length) versions.push({ role: 'oneanddone', fileName: 'One and Done Choir.pdf', serviceIds: [e.row.id], items, title: await title(e.eff, [e.eff], 'oneanddone') });
            }
        }
        const usable = versions.filter(v => v.items.length);
        if (!usable.length) continue;

        const res = await fetch('/api/generate-service-scores.php', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
            body: JSON.stringify({ serviceIds: g.ids, versions: usable, force: true })
        });
        const d = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(`${wkGroupLabel(g.rows)}: ${d.error || `HTTP ${res.status}`}`);
        for (const v of (d.versions || [])) {
            (v.missing || []).forEach(m => missing.add(m));
            if ((v.persisted || 0) > 0 && !g.roles.includes(v.role)) g.roles.push(v.role);
            if (v.role === 'cantor' && v.pdf) g.cantorPdf = v.pdf;
        }
        // Musiker-Mappen je Messe (nur wo Instrumentalisten eingetragen sind)
        for (const e of g.entries) {
            try {
                const r = await buildMusicianParts(e.row.id, servicePieces(musicFields, e.eff), (t) => progress(t, 10 + Math.round(80 * i / groups.length)), single(e, 'organist', []));
                r.missing.forEach(m => missing.add(m));
                if (r.made.length && !g.roles.includes('parts')) g.roles.push('parts');
            } catch (err) { logger.warn('[Parts]', err); notify.warning(`Musician parts (${wkGroupLabel([e.row])}): ${err.message}`); }
        }
    }
    // Choir: je Einheit eine Mappe fuer die (fast) gleichen Chor-/Ensemble-Messen — NIE ueber die
    // Einheiten hinweg (10:15 Church Choir ≠ Ensembles in B); Abweichendes mit „ONLY …"
    const choirGroups = wkChoirClusters(entries, musicFields, serviceChoirsData);
    for (const { entries: c, flags } of choirGroups) {
        const items = wkMergedItems(c, musicFields, filesIndex, 'choir', NO_PROCESSION_FIELDS, flags);
        if (!items.length) continue;
        progress(`Preparing choir ${wkGroupLabel(c.map(e => e.row))}…`, 92);
        const variants = wkSlotVariants(c, musicFields);
        const versions = [{ role: 'choir', fileName: 'Choir.pdf', items, title: await title(c[0].eff, c.map(e => e.eff), 'choir', variants) }];
        // Guest Singer: nur Messen dieser Gruppe mit Zusatzsaengern bekommen sie (Server prueft EnsembleSeats)
        const guestItems = wkMergedItems(c, musicFields, filesIndex, 'guest', NO_PROCESSION_FIELDS, guestFlags(flags));
        if (guestItems.length) versions.push({ role: 'guest', fileName: GUEST_FILE, items: guestItems, title: await title(c[0].eff, c.map(e => e.eff), 'guest', variants) });
        const res = await fetch('/api/generate-service-scores.php', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
            body: JSON.stringify({ serviceIds: c.map(e => e.row.id), force: true, versions })
        });
        const d = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(`Choir ${wkGroupLabel(c.map(e => e.row))}: ${d.error || `HTTP ${res.status}`}`);
        for (const v of (d.versions || [])) {
            (v.missing || []).forEach(m => missing.add(m));
            if ((v.persisted || 0) > 0) for (const g of groups) if (c.some(e => g.ids.includes(e.row.id)) && !g.roles.includes(v.role)) g.roles.push(v.role);
        }
    }
    return { groups, missing: [...missing] };
}

/** Download-Link (ohne Anmeldung) auf die Rollen-Mappe einer Gruppe — von ihrer LETZTEN Messe, er gilt bis zu deren Tag. */
async function wkScoreLink(group, role) {
    const serviceId = group.ids[group.ids.length - 1];
    try {
        const res = await fetch(`/api/occasion-files.php?dienste_id=${encodeURIComponent(serviceId)}`, { credentials: 'same-origin' });
        const d = await res.json().catch(() => ({}));
        const s = (d.serviceScores || []).find(x => String(x.role) === role);
        return s?.tokenUrl ? window.location.origin + s.tokenUrl : '';
    } catch (e) {
        logger.warn(`[Weekend] Link (${role}) fuer Dienst ${serviceId} nicht ermittelbar`, e);
        return '';
    }
}

function wkPersonName(benutzerData, id) {
    const b = (benutzerData || []).find(x => String(x.fields?.BenutzerID ?? x.BenutzerID ?? x.fields?.id ?? x.id) === String(id));
    return b ? `${b.fields?.Vorname ?? b.Vorname ?? ''} ${b.fields?.Nachname ?? b.Nachname ?? ''}`.trim() : '';
}
function wkPersonEmail(benutzerData, id) {
    const b = (benutzerData || []).find(x => String(x.fields?.BenutzerID ?? x.BenutzerID ?? x.fields?.id ?? x.id) === String(id));
    return String(b?.fields?.Email ?? b?.Email ?? '').trim();
}

/** Alles, was beide Wochenend-Wege brauchen (Dienste sind schon geladen). */
async function wkLoadData(diensteData) {
    const [filesData, benutzerData, worksData, composerData, fileTypesData, serviceChoirsData, choirsData] = await Promise.all([
        dataService.load('Files', true),
        dataService.load('Benutzer'),
        dataService.load('Works'),
        dataService.load('Composer'),
        dataService.load('FileTypes'),
        dataService.load('ServiceChoirs'),
        dataService.load('Choirs'),
        dataService.load('Category').catch(() => [])
    ]);
    return {
        diensteData, benutzerData, worksData, composerData, serviceChoirsData, choirsData,
        filesIndex: buildFilesIndex(filesData, fileTypesData),
        choirDiensteIds: buildChoirServiceIds(serviceChoirsData)
    };
}

/** „Generate PDFs" am OLQA-Wochenende: alle Gruppen, ohne Mail. null = kein OLQA-Wochenende. */
async function wkGenerateDirect(fullServiceRecord, musicFields, progress) {
    const diensteData = await dataService.load('Dienste');
    const rows = await olqaWeekendRows(fullServiceRecord, diensteData);
    if (!rows) return null;
    progress('Loading music data…', 5);
    const data = await wkLoadData(diensteData);
    const { groups, missing } = await wkGenerateAll(rows, wkRow(fullServiceRecord), musicFields, data, progress);
    progress('Done', 100);
    const roles = [...new Set(groups.flatMap(g => g.roles))];
    if (!roles.length) throw new Error('No sheet music found for this weekend');
    return { roles, missing, raw: { groups: groups.map(g => ({ ids: g.ids, roles: g.roles })) } };
}

/**
 * „PDF for Musicians" am OLQA-Wochenende. Erzeugt die Mappen aller Gruppen, oeffnet das Mail-Fenster
 * EINMAL (Text fuer alle), verschickt dann je eingetragenem Kantor eine eigene Mail mit den Mappen
 * seiner Gruppen und je eingetragenem Organist eine Mail mit Download-Links — sonst an niemanden.
 * @returns {Promise<boolean>} false = kein OLQA-Wochenende (bisheriger Ablauf)
 */
async function wkPrepareMusicians(currentService, musicFields, fullServiceRecord, options, progress) {
    const diensteData = await dataService.load('Dienste');
    const rows = await olqaWeekendRows(fullServiceRecord, diensteData);
    if (!rows) return false;
    progress('Loading music data…', 5);
    const data = await wkLoadData(diensteData);
    const master = wkRow(fullServiceRecord);
    const { benutzerData } = data;

    const { groups, missing } = await wkGenerateAll(rows, master, musicFields, data, progress);
    try { await options.onScoresPersisted?.({ groups }); } catch (e) { logger.warn('[Weekend] onScoresPersisted failed', e); }
    if (missing.length) notify.warning(`Missing files: ${missing.join(', ')}`);

    // Wer singt/spielt in welchen Gruppen (nur Eingetragene)
    const cantorGroups = new Map();     // email → [group]
    const organistGroups = new Map();
    const add = (map, email, g) => {
        const k = email.toLowerCase();
        if (!map.has(k)) map.set(k, []);
        if (!map.get(k).includes(g)) map.get(k).push(g);
    };
    for (const g of groups) {
        for (const r of g.rows) {
            const c = wkPersonEmail(benutzerData, r.BenutzerID);
            if (c && !Number(r.NoCantor || 0)) add(cantorGroups, c, g);
            const o = wkPersonEmail(benutzerData, r.OrganistID);
            if (o && !Number(r.NoOrganist || 0)) add(organistGroups, o, g);
        }
    }

    // Festtags-Anhaenge (anlass-gebunden) gehen an jeden Kantor mit
    let occasionUrls = [];
    try {
        const ids = rows.map(r => r.id).join(',');
        const r = await fetch('/api/occasion-files.php?action=service_files&ids=' + encodeURIComponent(ids), { credentials: 'same-origin' });
        const d = await r.json();
        const origin = window.location.origin.replace(/\/$/, '');
        occasionUrls = (d.files || []).map(f => `${origin}/src/server/download_for_automation.php?occFile=${f.id}&token=%%TOKEN%%`);
    } catch (e) { logger.warn('[Weekend] Festtags-Anhaenge uebersprungen', e); }

    const templateId = resolveTemplateId(options.context, 'cantor');
    const { subject, bodyHtml } = buildCantorEmailBody(master, rows, benutzerData, templateId);

    const emails = [...cantorGroups.keys()];
    if (!emails.length && !organistGroups.size) throw new Error('No cantor or organist is assigned this weekend');
    const recipients = emails.map(email => {
        const b = (benutzerData || []).find(x => String(x.fields?.Email ?? x.Email ?? '').trim().toLowerCase() === email.toLowerCase());
        const name = b ? `${b.fields?.Vorname ?? b.Vorname ?? ''} ${b.fields?.Nachname ?? b.Nachname ?? ''}`.trim() : '';
        return { name: name || email, email };
    });

    const organistTplId = resolveTemplateId(String(options.context || '').replace(/_cantor$/, '_organist'), 'mass_organist');
    const organistMail = buildMassOrganistEmailBody(master, rows, benutzerData, organistTplId);
    const organistNames = [...organistGroups.entries()].map(([e, list]) => {
        const r = list[0].rows.find(x => wkPersonEmail(benutzerData, x.OrganistID).toLowerCase() === e);
        return `${wkPersonName(benutzerData, r?.OrganistID) || e} (${list.map(g => wkGroupLabel(g.rows)).join(' | ')})`;
    });

    const linkList = async (list, role) => {
        const lines = [];
        for (const g of list) {
            const url = await wkScoreLink(g, role);
            if (url) lines.push(`<li><a href="${url}">${wkGroupLabel(g.rows)}</a></li>`);
        }
        return lines.length ? `<ul style="margin:10px 0;padding-left:20px;">${lines.join('')}</ul>`
            + '<span style="font-size:12px;color:#666666">These links work until the day of the service.</span>' : '';
    };
    const post = async (payload) => {
        const res = await fetch('/api/mail-send.php', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
            body: JSON.stringify(payload)
        });
        if (!res.ok) {
            const d = await res.json().catch(() => ({}));
            throw new Error(d.error || `HTTP ${res.status}`);
        }
    };

    progress('Opening email…', 95);
    await showEmailModal({
        subject,
        bodyText: bodyHtml,
        recipients,
        webhookUrl: getWebhookUrl(),
        attachmentNote: `📎 ${groups.length} music package${groups.length === 1 ? '' : 's'} this weekend (${groups.map(g => wkGroupLabel(g.rows)).join(' | ')}) — each cantor gets the ones for their Masses; only people assigned to a Mass get an email`,
        secondary: organistNames.length ? {
            label: 'Also send the organist emails',
            recipientsText: organistNames.join(', '),
            subject: organistMail.subject,
            bodyHtml: organistMail.bodyHtml,
            hint: 'Each organist gets one email with a download link per package they play — valid until the day of the service.'
        } : null,
        sendOverride: async (payload, sendCtx) => {
            const sent = [];
            const failed = [];
            const skipped = [];
            const base = {
                asUser: payload.asUser,   // im Mail-Fenster geschrieben → vom eigenen Google-Konto
                emailSubject: payload.emailSubject,
                emailBodyHtml: payload.emailBodyHtml,
                emailBodyText: payload.emailBodyText,
                StatusHook: 'OnlyMail'
            };
            const extra = payload.attachments || [];   // im Mail-Fenster hochgeladen → an alle Kantoren-Mails
            for (const email of payload.kantorEmails || []) {
                const mine = cantorGroups.get(email.toLowerCase()) || [];
                // Nur wer an einer Messe eingetragen ist, bekommt Noten (von Hand ergaenzte Adressen nicht)
                if (!mine.length) { skipped.push(email); continue; }
                const pdfs = mine.filter(g => g.cantorPdf);
                const bytes = pdfs.reduce((n, g) => n + g.cantorPdf.length * 0.75, 0);
                const attach = pdfs.length === mine.length && bytes <= WK_MAX_ATTACH_BYTES;
                let html = base.emailBodyHtml;
                if (!attach) {
                    const links = await linkList(mine, 'cantor');
                    if (links) html += `<p><strong>Your music:</strong></p>${links}`;
                }
                try {
                    await post({
                        ...base,
                        emailBodyHtml: html,
                        kantorEmails: [email], kantorEmail: email,
                        ...(occasionUrls.length ? { pdfUrls: occasionUrls, pdfFileName: 'Feast attachments.pdf' } : {}),
                        attachments: [
                            ...(attach ? pdfs.map(g => ({ data: g.cantorPdf, name: wkFileName(g.rows, 'Cantor'), mime: 'application/pdf' })) : []),
                            ...extra
                        ]
                    });
                    sent.push(email);
                } catch (e) {
                    logger.error(`[Weekend] Cantor mail to ${email} failed`, e);
                    failed.push(`${email} (${e.message})`);
                }
            }
            let organistsSent = 0;
            if (sendCtx?.secondaryEnabled) {
                for (const [email, list] of organistGroups) {
                    const links = await linkList(list, 'organist');
                    if (!links) { failed.push(`${email} (organist PDF missing)`); continue; }
                    try {
                        await post({
                            asUser: payload.asUser,
                            emailSubject: organistMail.subject,
                            emailBodyHtml: `${organistMail.bodyHtml}<p><strong>Your music:</strong></p>${links}`,
                            emailBodyText: organistMail.bodyHtml.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
                            kantorEmails: [email], kantorEmail: email,
                            StatusHook: 'OnlyMail'
                        });
                        organistsSent++;
                    } catch (e) {
                        logger.error(`[Weekend] Organist mail to ${email} failed`, e);
                        failed.push(`${email} (${e.message})`);
                    }
                }
            }
            if (sent.length) await markMusicSentForServices(rows);
            // Nichts rausgegangen → Fehler ans Mail-Fenster (es bleibt offen und meldet ihn einmal)
            if (!sent.length && !organistsSent) throw new Error(failed.join('; ') || 'Only people assigned to a Mass receive music');
            const skipNote = skipped.length ? ` Not sent (not assigned to a Mass): ${skipped.join(', ')}.` : '';
            if (failed.length) {
                notify.warning(`Sent ${sent.length + organistsSent}, failed: ${failed.join('; ')}.${skipNote}`);
            } else if (skipped.length) {
                notify.warning(`Sent ${sent.length} cantor and ${organistsSent} organist emails.${skipNote}`);
            } else {
                notify.success(`Sent ${sent.length} cantor and ${organistsSent} organist email${sent.length + organistsSent === 1 ? '' : 's'}`);
            }
        }
    });
    return true;
}

/**
 * Buero-Klammer: Uebersicht der Mappen des ganzen OLQA-Wochenendes — Gruppen wie beim Erzeugen
 * (wkBuildGroups nach dem aktuellen Plan), je Gruppe die gespeicherten Rollen-PDFs und die
 * markierten Stuecke („ONLY …"). null = kein OLQA-Wochenende.
 * → { title, groups: [{ label, ids:[], scores:{cantor,organist}, choirs:[{label,score}], oneanddone:[…], marks:[{title,note}] }] }
 */
/**
 * Messen des OLQA-Wochenendes, zu dem `record` gehoert (auch wenn eine Nicht-Master-Messe offen ist),
 * mit der Musik, die in jeder Messe erklingt. null = kein OLQA-Wochenende.
 */
async function wkWeekendEntries(record, musicFields) {
    const diensteData = await dataService.load('Dienste');
    const all = (diensteData || []).map(wkRow);
    const cur = wkRow(record);
    // Die Klammer haengt an der geoeffneten Messe; das Wochenende finden wir ueber ihren Master
    const { findLinkedMainMass } = await import('/modules/Services/linked-mass.js');
    const shape = (r) => ({
        id: r.id, datum: String(r.Datum || '').slice(0, 10), uhrzeit: String(r.Uhrzeit || ''),
        typCode: Number(r.Auswahl), standalone: !!Number(r.Standalone || 0)
    });
    const main = findLinkedMainMass(shape(cur), all.map(shape));
    const master = main ? (all.find(r => String(r.id) === String(main.id)) || cur) : cur;
    const rows = await olqaWeekendRows(master, diensteData);
    if (!rows) return null;

    const [serviceChoirsData, choirsData, worksData] = await Promise.all([
        dataService.load('ServiceChoirs'), dataService.load('Choirs'), dataService.load('Works')
    ]);
    const choirIds = buildChoirServiceIds(serviceChoirsData);
    const choirs = (choirsData || []).map(c => (c.fields ? { id: c.id, ...c.fields } : c));
    const choirName = (id) => (serviceChoirsData || []).map(r => r.fields ?? r).filter(r => String(r.DiensteID) === String(id))
        .map(r => choirs.find(c => String(c.id) === String(r.ChoirID))?.Name).filter(Boolean).join(', ');
    const workTitle = (id) => {
        const w = (worksData || []).find(x => String(x.fields?.WorksID ?? x.WorksID ?? x.id) === String(id));
        return String(w?.fields?.Title ?? w?.Title ?? `Work ${id}`);
    };
    const entries = rows.map(row => {
        const hasChoir = choirIds.has(String(row.id));
        return { row, hasChoir, eff: wkEffectiveRecord(master, row, String(row.id) === String(master.id), hasChoir, musicFields) };
    });
    return { master, rows, entries, serviceChoirsData, choirName, workTitle };
}

export async function loadWeekendScoresOverview(record, musicFields) {
    const wk = await wkWeekendEntries(record, musicFields);
    if (!wk) return null;
    // Eigene Messe am Wochenende, die nicht zum Zyklus gehört (z. B. Remembrance Mass, Typ 44): keine
    // Wochenend-Übersicht, sondern ihre eigenen Mappen (04.11.2026 — sonst fehlten sie im Anhänge-Fenster)
    const ownId = String(wkRow(record).id ?? '');
    if (ownId && !wk.rows.some(r => String(r.id) === ownId)) return null;
    const { master, rows, entries, serviceChoirsData, choirName, workTitle } = wk;

    const scores = new Map(await Promise.all(rows.map(async r => {
        try {
            const res = await fetch(`/api/occasion-files.php?dienste_id=${encodeURIComponent(r.id)}`, { credentials: 'same-origin' });
            const d = await res.json().catch(() => ({}));
            return [String(r.id), d.serviceScores || []];
        } catch { return [String(r.id), []]; }
    })));

    const groups = wkBuildGroups(entries, musicFields).map(g => {
        const out = { label: wkGroupLabel(g.map(e => e.row)), ids: g.map(e => String(e.row.id)), scores: {}, choirs: [], oneanddone: [], marks: [] };
        for (const e of g) {
            const s = scores.get(String(e.row.id)) || [];
            for (const role of ['cantor', 'organist']) {
                const sc = s.find(x => x.role === role);
                if (sc && !out.scores[role]) out.scores[role] = sc;
            }
            const od = s.find(x => x.role === 'oneanddone');
            if (od) out.oneanddone.push({ label: formatTime(e.row.Uhrzeit), score: od });
            const pt = s.filter(x => x.role === 'parts');   // Musiker-Mappen + Übersicht dieser Messe
            if (pt.length) (out.parts ||= []).push({ label: formatTime(e.row.Uhrzeit), scores: pt });
        }
        for (const variants of Object.values(wkSlotVariants(g, musicFields))) {
            for (const v of variants) if (v.note && !isNaN(Number(v.value)) && Number(v.value) > 0) out.marks.push({ title: workTitle(v.value), note: v.note });
        }
        return out;
    });
    // Choir-Mappen wie beim Erzeugen (je Einheit); sie haengen an der Karte ihrer Einheit
    const choirPackages = wkChoirClusters(entries, musicFields, serviceChoirsData).map(({ entries: c }) => {
        const sc = c.map(e => (scores.get(String(e.row.id)) || []).find(x => x.role === 'choir')).find(Boolean) || null;
        const guest = c.map(e => (scores.get(String(e.row.id)) || []).find(x => x.role === 'guest')).find(Boolean) || null;
        const marks = [];
        for (const variants of Object.values(wkSlotVariants(c, musicFields))) {
            for (const v of variants) if (v.note && Number(v.value) > 0) marks.push({ title: workTitle(v.value), note: v.note });
        }
        return {
            // Nur die Ensemble-Namen (ohne Uhrzeit) — die Zeile soll kurz bleiben
            label: [...new Set(c.map(e => choirName(e.row.id) || 'Choir'))].join(' + '),
            ids: c.map(e => String(e.row.id)), score: sc, guest, marks
        };
    });
    for (const c of choirPackages) {
        const g = groups.find(x => c.ids.some(id => x.ids.includes(id)));
        if (g) (g.choirPackages ||= []).push(c);
    }
    return { title: String(master.Feast || ''), groups };
}

/**
 * Deckblatt fuer „Download All" am OLQA-Wochenende: die Master-Messe ist der Standard; je Musik-Position
 * die Messen, die davon abweichen (gleiche Abweichung zusammengefasst). null = kein OLQA-Wochenende.
 * @returns {Promise<null|{master:Object, masterLabel:string, effs:Object[], deviations:Object<string,Array<{label:string,value:*}>>}>}
 */
export async function loadWeekendDeviations(record, musicFields) {
    const wk = await wkWeekendEntries(record, musicFields);
    if (!wk) return null;
    const std = wk.entries.find(e => String(e.row.id) === String(wk.master.id)) || wk.entries[0];
    const norm = (v) => (wkEmpty(v) ? '' : String(v));
    const deviations = {};
    for (const def of Object.values(musicFields || {})) {
        const k = def?.dbKey;
        // Dismissals gehoeren nur der 8:30 — dafuer hat das Blatt schon die Fussnote
        if (!k || def.isDismissal || WK_OWN_ONLY_KEYS.includes(k) || deviations[k]) continue;
        const byVal = new Map();
        for (const e of wk.entries) {
            if (e === std || norm(e.eff[k]) === norm(std.eff[k])) continue;
            const key = norm(e.eff[k]);
            if (!byVal.has(key)) byVal.set(key, { value: key ? e.eff[k] : null, rows: [] });
            byVal.get(key).rows.push(e.row);
        }
        if (byVal.size) deviations[k] = [...byVal.values()].map(x => ({ label: wkGroupLabel(x.rows), value: x.value }));
    }
    return { master: std.eff, masterLabel: wkMassLabel(std.row), effs: wk.entries.map(e => e.eff), deviations };
}
