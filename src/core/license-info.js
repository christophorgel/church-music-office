/**
 * src/core/license-info.js — Lizenz-Regeln je Werk (OLQA, seit 06.10.2026).
 *
 * Gemeinsame Quelle für Insights → Licensing (license-report.js), den „Ready"-Knopf im
 * Service-Fenster und die Copyright-Liste der Übersichtsdatei (ServiceTitlePdf.js):
 *   - Lizenz eines Werks: Works.LicenseSource; ohne Eintrag gilt OneLicense, wenn sein Gesangbuch
 *     (Hymnals.ReportOneLicense) dafür markiert ist (das frühere Werk-Häkchen ist seit Migration 171
 *     in LicenseSource übertragen), sonst die des Sammelbands. „Public domain" nur, wenn von Hand gesetzt.
 *   - Gemeldet (Reprint, Stream Sonntag 10:15) und abgedruckt (Copyright-Zeile) wird nur
 *     Gemeindegesang: Lieder, Psalmen, Alleluia-Verse/-Rufe, Messvertonungen, Kommunion-Antiphonen —
 *     Chor- und Orgelwerke (Anthems) nie.
 *   - Copyright-Zeile: Works.CopyrightText (vorbefüllt aus den Gesangbuch-Scans).
 * Keine DOM-/Daten-Zugriffe, damit es unter Node testbar bleibt.
 */

/** Archiv-Kategorien, deren Stücke im Bulletin abgedruckt werden (Gemeindegesang). */
export const PRINTED_CATEGORY_IDS = new Set([
    4,    // HymnTune
    5,    // Liturgy (Responsorial Psalm)
    9,    // Liturgy (Alleluia Verse)
    22,   // Liturgy (Mass Settings)
    23,   // Liturgy (Alleluia Refrain)
    28,   // Liturgy (Communion) — Kommunion-Antiphonen werden gemeldet (Nutzer 06.10.2026), Anthems nicht
]);

/** Lizenzen, für die im Bulletin eine Copyright-Zeile stehen muss. */
const NEEDS_CREDIT = new Set(['onelicense', 'ccli', 'other']);
let oneLicenseHymnals = new Set();
/** Gesangbücher mit „Report to OneLicense" (Hymnals.ReportOneLicense) — einmal nach dem Laden setzen. */
export function setOneLicenseHymnals(hymnals) {
    oneLicenseHymnals = new Set((hymnals || [])
        .filter(h => Number(h.ReportOneLicense ?? h.fields?.ReportOneLicense) === 1)
        .map(h => String(h.HymnalsID ?? h.id)));
}

const f = w => (w && w.fields) ? w.fields : (w || {});

let workIndex = new Map();
/**
 * Alle Werke (für die Vererbung vom Sammelband): Messteile und Alleluia-Verse übernehmen Lizenz und
 * Copyright-Zeile ihres Sammelbands (ParentWorkID, z. B. „Mass of Spirit and Grace", „Respond &
 * Acclaim 2026"), solange sie selbst keine haben — einmal am Band eintragen genügt.
 */
export function setWorkIndex(works) {
    workIndex = new Map((works || []).map(w => [String(w.id ?? w.WorksID ?? w.fields?.id), w]));
}
/** Sammelband eines Werks (oder null). */
export function parentOf(work) {
    const pid = f(work).ParentWorkID;
    return pid ? workIndex.get(String(pid)) || null : null;
}

/**
 * Sammelband, von dem ein Teil Lizenz und Copyright-Zeile erbt — nur bei gleichem Komponisten (oder wenn
 * einer fehlt). Eigene Stücke in einem fremden Band (z. B. eigene Verse in „Respond & Acclaim", OCP)
 * und Sammlungen vieler Komponisten (Cantor's Book) erben nichts (Nutzer 07.10.2026).
 */
export function inheritsFrom(work) {
    const parent = parentOf(work);
    if (!parent || parent === work) return null;
    const wc = Number(f(work).ComposerID) || 0, pc = Number(f(parent).ComposerID) || 0;
    return !wc || !pc || wc === pc ? parent : null;
}

/**
 * Unter welchem Eintrag steht ein Werk im Bericht / auf der Copyright-Seite? Ein Teil eines Sammelbands
 * (Messteil, Alleluia-Vers) steht unter dem Band, solange er keine eigene, abweichende Copyright-Zeile hat —
 * so erscheint eine Messe einmal mit ihrem Namen. Ein Teil mit abweichender Zeile bekommt einen eigenen
 * Eintrag (Nutzer 06.10.2026).
 */
export function entryOf(work) {
    const parent = inheritsFrom(work);
    if (!parent) return work;
    const norm = t => String(t || '').replace(/\s+/g, ' ').trim();
    const own = norm(f(work).CopyrightText);
    return !own || own === norm(f(parent).CopyrightText) ? parent : work;
}

/** Wirksame Lizenz eines Werks ('' = unbekannt). */
export function effectiveSource(work) {
    const w = f(work);
    const own = String(w.LicenseSource || '').trim();
    if (own) return own;
    // „Gemeinfrei" wird nie abgeleitet — nur von Hand gesetzt (Assistent prüft das, Nutzer 06.10.2026)
    if (w.HymnalsID && oneLicenseHymnals.has(String(w.HymnalsID))) return 'onelicense';
    const parent = inheritsFrom(work);
    return parent ? effectiveSource(parent) : '';
}

/** Wird das Stück im Bulletin abgedruckt (Gemeindegesang)? */
export function isCongregational(work) {
    return PRINTED_CATEGORY_IDS.has(Number(f(work).CategoryID));
}

/** Copyright-Zeile des Werks (Zeilenumbrüche aus den Scans → „; "). */
export function copyrightLine(work) {
    const own = String(f(work).CopyrightText || '').replace(/\s*\n+\s*/g, '; ').trim();
    if (own) return own;
    const parent = inheritsFrom(work);
    return parent ? copyrightLine(parent) : '';
}

/** Copyright-Angabe mit Zeilenumbrüchen, wie sie im Bulletin gedruckt wird (Copyright-Seite der Übersicht). */
export function copyrightBlock(work) {
    const own = String(f(work).CopyrightText || '').split(/\n+/).map(l => l.trim()).filter(Boolean).join('\n');
    if (own) return own;
    const parent = inheritsFrom(work);
    return parent ? copyrightBlock(parent) : '';
}

/**
 * Kurzform einer Copyright-Angabe fürs Bulletin — unser Muster (Nutzer 07.10.2026): nur ©, Jahr und
 * Rechteinhaber, bei mehreren Teilen mit „Text"/„Music"; „All rights reserved" und die Lizenznummer stehen
 * einmal über der Gruppe. Weg: Lebensdaten, Versmaß, Melodienamen, Textquellen ohne ©, Webseiten,
 * „All rights reserved", „Used with permission", „admin. by". Ohne © → '' (wird nicht gedruckt).
 *   „Text © 2010, ICEL. All rights reserved. Used with permission.⏎Music © 2007, 2009, Ricky Manalo, CSP.
 *    Published by OCP. All rights reserved."  →  „Text © 2010 ICEL; Music © 2007, 2009 Ricky Manalo, CSP, publ. OCP"
 * Eigene Erlaubnis („other"): „Spiritus Editions⏎“Psalm …” by Julian Revie © 2026" → „“Psalm …” by Julian Revie © 2026, Spiritus Editions"
 */
/**
 * Angabe ohne © aus dem Gesangbuch → „© Words: …; Music: …" (nur Namen/Quellen). Weg: Melodienamen in
 * Großbuchstaben, Versmaße, Lebensdaten und Jahre, „alt.".
 *   „Text: Psalm 100; William Kethe, d. c.1593; Doxology, Thomas Ken, 1637–1711⏎Tune: OLD HUNDREDTH, LM; Louis Bourgeois, c.1510–1561"
 *   → „© Words: Psalm 100; William Kethe; Doxology, Thomas Ken; Music: Louis Bourgeois"
 */
function olNamesCredit(raw) {
    const LABEL = /^(Words (?:and|&) Music|Text|Words|Tune|Music|Setting|Refrain|Verses)\s*(?:\([^)]*\))?\s*:\s*/i;
    const tidy = (part) => part
        .replace(/,?\s*\(?\b(?:b\.|d\.)?\s*(?:c\.\s*)?\d{4}\s*(?:[–-]\s*(?:c\.\s*)?\d{0,4})?\)?/g, '')
        .replace(/,?\s*\balt\.?$/i, '')
        .replace(/\s{2,}/g, ' ').replace(/^[\s,;.]+|[\s,;.]+$/g, '');
    const isTune = (part) => /^[A-Z][A-Z'’ .-]{2,}(?:,|$)/.test(part) || /♩/.test(part)
        || /,\s*(?:\d[\d .]*D?|L\.?M\.?|C\.?M\.?|S\.?M\.?)(?:\s*D)?(?:\s+with\b.*)?$/.test(part) || /^(?:[\d .]+D?|L\.?M\.?D?|C\.?M\.?D?|S\.?M\.?D?)(?:\s+with\b.*)?$/i.test(part);
    const out = [];
    for (const line of String(raw).split(/\n+|;\s*(?=(?:Text|Words|Tune|Music|Setting)\s*(?:\([^)]*\))?\s*:)/i).map(l => l.trim()).filter(Boolean)) {
        const lab = LABEL.exec(line);
        const label = !lab ? '' : /^Words (and|&)/i.test(lab[1]) ? 'Words & Music' : /^(Text|Words|Verses)$/i.test(lab[1]) ? 'Words' : /^Refrain$/i.test(lab[1]) ? 'Refrain' : 'Music';
        const body = (lab ? line.slice(lab[0].length) : line).split(/;\s*/).map(p => p.trim()).filter(p => p && !isTune(p)).map(tidy).filter(p => p && !/^(?:harm|arr|acc|adapt|alt)\.?$/i.test(p));
        if (body.length) out.push(`${label ? label + ': ' : ''}${body.join('; ')}`);
    }
    return out.length ? `© ${out.join('; ')}` : '';
}

export function compactCredit(text, source = '') {
    const raw = String(text || '').trim();
    if (!raw) return '';
    if (source === 'other') {
        const lines = raw.split(/\n+/).map(l => l.trim()).filter(Boolean);
        if (lines.length >= 2 && /^[“"]/.test(lines[1])) return `${lines.slice(1).join(' ')}, ${lines[0]}`;
        return lines.join(' ');
    }
    // OneLicense ohne ©: gemeinfreies Lied aus einem OneLicense-Gesangbuch — wird trotzdem gedruckt, mit © vorn
    // und nur den Namen (Nutzer 12.11.2026). So muss es niemand mehr nachtragen.
    if (!/©|\(c\)|copyright/i.test(raw)) return source === 'onelicense' ? olNamesCredit(raw) : '';
    // OneLicense ohne Jahr: „© Words: William Kethe; Thomas Ken; Music: Louis Bourgeois." (license-builder.js, 12.11.2026)
    // — gemeinfreies Lied aus einem OneLicense-Gesangbuch, wird so gedruckt
    if (source === 'onelicense' && /^©\s*(?:Words|Text|Music|Tune)\b/i.test(raw) && !/\d{4}/.test(raw)) {
        return raw.replace(/\s*\n+\s*/g, ' ').replace(/\s{2,}/g, ' ').replace(/[\s.]+$/, '');
    }
    const clean = (h) => h
        .replace(/\b(International copyright secured|All rights reserved|Used (?:with|by) permission(?: of)?)\.?/gi, '')
        .replace(/[\s•·]*\bPrinted in (?:the )?U\.?S\.?A\.?/gi, '')   // „GIA Publications, Inc. • • Printed in U.S.A" (25.10.2026)
        .replace(/\s*[•|]\s*\S+\.(?:com|org|net|co\.uk)\S*/gi, '').replace(/\b(?:www\.|https?:\/\/)\S+/gi, '')
        .replace(/,?\s*admin(?:istered)?\.? by .+$/i, '').replace(/,?\s*a division of .+$/i, '')
        .replace(/,\s*[^,]+,\s*(?:Inc\.?,\s*)?agent$/i, '').replace(/^:\s*/, '')
        .replace(/\s*\d{3,5} [^,]+(Avenue|Road|Street|Dr)\b.*$/i, '')
        .replace(/[\s.,;•]+$/, '').replace(/^[\s.,;•]+/, '').replace(/\s{2,}/g, ' ')
        .replace(/\bInc$/, 'Inc.');
    if (source === 'ccli') {   // „“Titel” words and music by A and B © 2011 Verlag" → „© 2011 A, B" (+ Verlag)
        const m = /by\s+(.+?)\s*(?:©|\(c\))\s*(\d{4}(?:\s*[,–-]\s*\d{4})*)?\s*(.*)$/i.exec(raw.replace(/\n+/g, ' '));
        if (m) {
            const who = m[1].replace(/\s+and\s+/gi, ', ').replace(/[.,;]+$/, '');
            const pub = clean(m[3] || '');
            return `© ${m[2] ? m[2] + ' ' : ''}${pub || who}`.trim();
        }
    }
    // Umbruch mitten in der Angabe („© 1997,⏎International Committee …“) ist kein neuer Abschnitt
    const segs = raw.replace(/,\s*\n\s*/g, ', ').split(/\n+|\s*\|\s*|;\s*(?=(?:Text|Words|Music|Tune|Setting|Refrain|Verses|Psalm)\b)/i).map(x => x.trim()).filter(Boolean);
    const out = [];
    let lastLabel = '';
    for (const seg of segs) {
        const lab = /^(Words (?:and|&) Music|Text|Words|Music|Tune|Setting|Refrain|Verses|Psalm)\b/i.exec(seg);
        if (lab) lastLabel = /^Words (and|&)/i.test(lab[1]) ? '' : (/^(Text|Words|Verses|Psalm)$/i.test(lab[1]) ? 'Text' : (/^Refrain$/i.test(lab[1]) ? 'Refrain' : 'Music'));
        // jedes © im Abschnitt einzeln: Jahre + Rechteinhaber bis zum Satzende
        const re = /(?:©|\(c\)|copyright)\s*(?:©\s*)?(\d{4}(?:\s*[,–-]\s*\d{4})*)?,?\s*(?:by\s+)?/gi;
        const hits = [...seg.matchAll(re)];
        hits.forEach((m, k) => {
            const rest = seg.slice(m.index + m[0].length, k + 1 < hits.length ? hits[k + 1].index : undefined);
            // Satzende am Punkt — aber nicht nach Initiale oder Kürzel („James J. Richardson", „Sisters of St. Joseph", „publ. OCP")
            let holder = clean(rest.replace(/^[\s.,]+/, '').split(';')[0].split(/(?<!\b(?:[A-Z]|St|Mt|Sr|Fr|Rev|Dr|publ))\.\s+(?=[A-Z])/)[0].replace(/\.\s*Published by.*$/i, ''));
            // Rechteinhaber vor dem © („Text: ICEL, © 1974")
            if (!holder) {
                const before = seg.slice(0, m.index).replace(/^(Words (?:and|&) Music|Text|Words|Music|Tune|Setting|Refrain|Verses|Psalm)\s*:\s*/i, '');
                const names = (before.split(/[;|]|\.\s+/).pop() || '').split(',').map(x => x.trim()).filter(x => x && !/\d{4}|\bb\.|^(tr|arr|acc|harm)\b/i.test(x));
                // Ordenskürzel gehört zum Namen davor („James Quinn, SJ")
                const last = names.pop() || '';
                holder = clean(/^(SJ|OSB|OP|OFM|CSP|CSC|CSsR|SND|SSND|OSF|RSM|IHM|OCD|OCSO)$/.test(last) && names.length ? `${names.pop()}, ${last}` : last);
            }
            if (!m[1] && !holder) return;   // leeres ©
            const publ = /Published by\s+([^.,;]+?)(?:\s+Publications)?(?:[.,;]|$)/i.exec(rest);
            if (/^published by\b/i.test(holder)) holder = '';   // „© 1979, published by OCP" → „© 1979, publ. OCP"
            const who = [holder, publ ? `publ. ${publ[1].trim()}` : ''].filter(Boolean).join(', ');
            const piece = ['©', m[1] ? m[1].replace(/\s*,\s*/g, ', ') : '', who].filter(Boolean).join(' ');
            out.push({ label: lastLabel, piece });
        });
    }
    if (!out.length) return '';
    const uniq = out.filter((o, i) => out.findIndex(x => x.piece === o.piece) === i);
    if (uniq.length === 1) return uniq[0].piece;
    // gleiche Kennung zusammenfassen: „Text © 2018 USCCB, © 1969 ICEL; Music © …"
    const groups = [];
    for (const o of uniq) {
        const g = groups.find(x => x.label === o.label);
        if (g) g.pieces.push(o.piece); else groups.push({ label: o.label, pieces: [o.piece] });
    }
    return groups.map(g => `${g.label ? g.label + ' ' : ''}${g.pieces.join(', ')}`).join('; ');
}

/** Braucht das Werk eine Copyright-Zeile im Bulletin? */
export function needsCopyrightLine(work) {
    return isCongregational(work) && NEEDS_CREDIT.has(effectiveSource(work));
}

/**
 * Was fehlt einem Werk, bevor der Gottesdienst „Ready" sein kann?
 * 'license' = Lizenz unbekannt · 'copyright' = abgedruckt, aber ohne Copyright-Zeile ·
 * 'nocopyright' = Zeile ohne © (wird nicht gedruckt).
 */
export function missingInfo(work) {
    if (!work) return ['license'];
    const out = [];
    if (!effectiveSource(work)) out.push('license');
    else if (needsCopyrightLine(work) && !copyrightLine(work)) out.push('copyright');
    // Angabe da, aber ohne © (z. B. Gather: „Be Joyful, Mary") → druckt nichts; gemeinfrei oder Zeile fehlt?
    else if (needsCopyrightLine(work) && !compactCredit(copyrightBlock(work), effectiveSource(work))) out.push('nocopyright');
    return out;
}

/** Fingerabdruck der Stücke eines Gottesdienstes — ändert er sich nach „Ready", ist er wieder offen. */
export function piecesHash(workIds) {
    return [...new Set((workIds || []).map(String).filter(Boolean))].sort((a, b) => Number(a) - Number(b)).join(',');
}

/**
 * Schlusszeile unter der Copyright-Liste. numbers = { onelicense: '706271', ccli: '1841121' };
 * nur die Lizenzen, die in der Liste vorkommen.
 */
export function acknowledgmentFooter(sources, numbers = {}) {
    const parts = [];
    if (sources.has('onelicense') && numbers.onelicense) parts.push(`Reprinted under ONELICENSE.NET #${numbers.onelicense}.`);
    if (sources.has('ccli') && numbers.ccli) parts.push(`CCLI License #${numbers.ccli}.`);
    return parts.length ? `All rights reserved. ${parts.join(' ')}` : '';
}
