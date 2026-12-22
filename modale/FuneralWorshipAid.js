/**
 * /modale/FuneralWorshipAid.js — Worship Aid für Beerdigungen (25.10.2026, Variante A).
 * Ein Knopf im Funeral-Fenster baut aus der Gottesdienstordnung ein Heft im Stil des Sonntags-Bulletins
 * (Seiten 3–7: blaues „WORSHIP AID"-Band, graublaue Abschnittsbalken, Titel links, Noten/Text rechts),
 * US Letter, höchstens 4 Seiten (Schrift und Kästen werden notfalls kleiner).
 * Noten: die ganze Melody-Datei (FileTypes 7) als Bild, Rand weggeschnitten; ohne Datei ein Platzhalter-Kasten.
 * Noten-Ausschnitte (nur die Zeilen) kommen später.
 * Strophen aus Works.Verses, Messteile als Melody-Bild (sonst Text), Vaterunser nur als Titel, Copyright-Zeilen wie im Overview-PDF.
 * Name (Dienste.Deceased) und Lesungen (Lesung 1, Lesung 2, Evangelium) aus dem Funeral-Fenster.
 * Worship Aid Studio (20.11.2026, modale/WorshipAidStudio.js): opts.layout = Dienste.WorshipAidLayout
 * {items: {<key>: {hidden, label, breakBefore, notation:false, verses:[Nr…], rows:[Index…]}}} — je Element der Feier;
 * build() liefert dazu elements (alle Elemente mit Kennung, auch ausgeblendete) und boxes (Lage im Heft, für die Vorschau).
 */
import { dataService } from '/src/core/data-service.js';
import { configService } from '/src/core/config-service.js';
import { notify } from '/src/core/notifications.js';
import { logger } from '/src/core/logger.js';
import { formatDay } from '/src/core/parish-time.js';
import { isSentinelValue, sentinelLabel } from '/src/core/MusicFieldRegistry.js';
import { setOneLicenseHymnals, setWorkIndex, effectiveSource, isCongregational, copyrightBlock, compactCredit, entryOf } from '/src/core/license-info.js';

async function loadJsPDF() {
    if (!window.jspdf) await import('https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js');
    return window.jspdf.jsPDF;
}

// Farben und Maße des Bulletins (gemessen an „1025480.pdf", Seiten 3–7)
const BLUE = [61, 82, 143];
const BAR = [182, 189, 208];
const INK = [20, 20, 20];
const GREY = [120, 128, 150];
const PAGE_W = 612, PAGE_H = 792;
const L = 27, R = 585;            // Außenkanten (Band, Balken)
const LABEL_X = 48;               // Titel links
const COL_X = 216, COL_W = R - COL_X;   // Inhalt rechts
const BOTTOM = 740, PAGE_NO_Y = 764;
const MAX_PAGES = 4;
export const WORSHIP_AID_MAX_PAGES = MAX_PAGES;
// Hochzeiten (22.11.2026): mehr Teile (zwei Prozessionen, Gloria, Trauung) — bis 8 Seiten = zwei gefaltete Bögen
const MAX_PAGES_WEDDING = 8;
export const worshipAidMaxPages = (kind) => kind === 'wedding' ? MAX_PAGES_WEDDING : MAX_PAGES;

// Feste Texte der Gemeinde (Messteile nach dem Missale), wenn es keine Melody-Datei gibt
const TEXTS = {
    Holy: ['Holy, Holy, Holy Lord God of hosts.', 'Heaven and earth are full of your glory.', 'Hosanna in the highest.',
        'Blessed is he who comes in the name of the Lord.', 'Hosanna in the highest.'],
    MysteryA: ['We proclaim your Death, O Lord,', 'and profess your Resurrection', 'until you come again.'],
    MysteryB: ['When we eat this Bread and drink this Cup,', 'we proclaim your Death, O Lord,', 'until you come again.'],
    MysteryC: ['Save us, Savior of the world,', 'for by your Cross and Resurrection', 'you have set us free.'],
    Amen: ['Amen.'],
    Agnus: ['Lamb of God, you take away the sins of the world,', '   have mercy on us.', 'Lamb of God, you take away the sins of the world,',
        '   have mercy on us.', 'Lamb of God, you take away the sins of the world,', '   grant us peace.'],
};

// Antworten der Gemeinde in der Eucharistiefeier (Order of Mass, Roman Missal 2011); V = Priester, R = Gemeinde (Nutzer 20.11.2026)
const RESPONSES = {
    gifts: [['V', 'Blessed are you, Lord God of all creation, for through your goodness we have received the bread we offer you: fruit of the earth and work of human hands, it will become for us the bread of life.'],
        ['R', 'Blessed be God for ever.'],
        ['V', 'Blessed are you, Lord God of all creation, for through your goodness we have received the wine we offer you: fruit of the vine and work of human hands, it will become our spiritual drink.'],
        ['R', 'Blessed be God for ever.']],
    orate: [['V', 'Pray, brothers and sisters, that my sacrifice and yours may be acceptable to God, the almighty Father.'],
        ['R', 'May the Lord accept the sacrifice at your hands for the praise and glory of his name, for our good and the good of all his holy Church.']],
    preface: [['V', 'The Lord be with you.'], ['R', 'And with your spirit.'], ['V', 'Lift up your hearts.'], ['R', 'We lift them up to the Lord.'],
        ['V', 'Let us give thanks to the Lord our God.'], ['R', 'It is right and just.']],
    doxology: [['R', 'For the kingdom, the power and the glory are yours now and for ever.']],
    // ganzes Vaterunser (Studio: „Print the full text"), mit Embolismus des Priesters
    lordsPrayer: [['R', 'Our Father, who art in heaven, hallowed be thy name; thy kingdom come, thy will be done on earth as it is in heaven. Give us this day our daily bread, and forgive us our trespasses, as we forgive those who trespass against us; and lead us not into temptation, but deliver us from evil.'],
        ['V', 'Deliver us, Lord, we pray, from every evil, graciously grant peace in our days, that, by the help of your mercy, we may be always free from sin and safe from all distress, as we await the blessed hope and the coming of our Savior, Jesus Christ.'],
        ['R', 'For the kingdom, the power and the glory are yours now and for ever.']],
    peace: [['V', 'The peace of the Lord be with you always.'], ['R', 'And with your spirit.']],
    cross: [['V', 'In the name of the Father, and of the Son, and of the Holy Spirit.'], ['R', 'Amen.']],
    blessing: [['V', 'The Lord be with you.'], ['R', 'And with your spirit.'],
        ['V', 'May almighty God bless you, the Father, and the Son, and the Holy Spirit.'], ['R', 'Amen.']],
    reading: [['V', 'The word of the Lord.'], ['R', 'Thanks be to God.']],
    gospel: (who) => [['V', 'The Lord be with you.'], ['R', 'And with your spirit.'],
        ['V', `A reading from the holy Gospel according to ${who}.`], ['R', 'Glory to you, O Lord.'],
        ['V', 'The Gospel of the Lord.'], ['R', 'Praise to you, Lord Jesus Christ.']],
    communion: [['V', 'Behold the Lamb of God, behold him who takes away the sins of the world. Blessed are those called to the supper of the Lamb.'],
        ['R', 'Lord, I am not worthy that you should enter under my roof, but only say the word and my soul shall be healed.']],
};
const ICEL_ACK = 'Excerpts from the English translation of The Roman Missal (c) 2010, International Commission on English in the Liturgy Corporation. All rights reserved.';
const ICEL_ACK_OCM = 'Excerpts from the English translation of The Roman Missal (c) 2010 and The Order of Celebrating Matrimony (c) 2013, International Commission on English in the Liturgy Corporation. All rights reserved.';
// Antworten der Gemeinde in der Trauung (Order of Celebrating Matrimony, 2016)
const WEDDING_RESPONSES = {
    consent: [['V', 'Let us bless the Lord.'], ['R', 'Thanks be to God.']],
    rings: [['V', 'May the Lord bless these rings, which you will give to each other as the sign of your love and fidelity.'], ['R', 'Amen.']],
};

// In paradisum: lateinischer Text (Liturgie) und die englische Fassung (vom Nutzer, 25.10.2026); Leerzeile nach „Jerusalem"
const IN_PARADISUM = {
    la: ['In paradisum deducant te Angeli;', 'in tuo adventu suscipiant te martyres,', 'et perducant te in civitatem sanctam Ierusalem.', '',
        'Chorus angelorum te suscipiat,', 'et cum Lazaro quondam paupere', 'aeternam habeas requiem.'],
    en: ['May the Angels lead you into paradise:', 'may the martyrs receive you at your coming,', 'and lead you into the holy city, Jerusalem.', '',
        'May the choir of Angels receive you,', 'and with Lazarus, who once was poor,', 'may you have everlasting rest.'],
};

// Die PDF-Standardschrift kennt Gedankenstriche, typografische Anführungen und ℟ nicht
const plain = (t) => String(t ?? '').replace(/[–—]/g, '-').replace(/[“”„]/g, '"').replace(/[‘’‚]/g, "'")
    .replace(/\u00a0/g, ' ').replace(/…/g, '...').replace(/℟\.?/g, 'R.')
    // Kapitälchen („Lᴏʀᴅ" in den Psalmen) → Großbuchstaben, alles übrige außerhalb von Latin-1 fällt weg
    .replace(/[ᴀʙᴄᴅᴇꜰɢʜɪᴊᴋʟᴍɴᴏᴘʀꜱᴛᴜᴠᴡʏᴢ]/g, (c) => SMALL_CAPS[c])
    .replace(/[^\x00-\xFF•]/g, '');
const SMALL_CAPS = Object.fromEntries([...'ᴀʙᴄᴅᴇꜰɢʜɪᴊᴋʟᴍɴᴏᴘʀꜱᴛᴜᴠᴡʏᴢ'].map((c, i) => [c, 'ABCDEFGHIJKLMNOPRSTUVWYZ'[i]]));

const f = (w) => (w && w.fields) ? w.fields : (w || {});

function htmlToText(s) {
    const div = document.createElement('div');
    div.innerHTML = String(s || '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li)>/gi, '\n');
    return (div.textContent || '').replace(/\r/g, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** Strophen aus Works.Verses: Absätze (Leerzeile) → [{ lines, refrain }]; „℟." am Ende = Kehrvers-Zeichen. */
function versesOf(work, { keepLines = false } = {}) {
    // Absatz = Strophe. Quill-Texte (Psalmen) trennen Strophen mit leeren Absätzen (<p><br></p>), dort ist
    // ein </p> nur ein Zeilenende; sonst (Verses-Fenster: <p>Strophe<br>Zeile</p>) ist jeder Absatz eine Strophe.
    const raw = String(f(work).Verses || '');
    const html = /<p>\s*<br\s*\/?>\s*<\/p>/i.test(raw) ? raw : raw.replace(/<\/p>/gi, '</p>\n');
    const txt = htmlToText(html).replace(/[ \t]*\[(?:refrain|chorus|ref\.?)\][ \t]*/gi, '').trim();   // „[Refrain]"-Hinweise weg
    if (!txt) return [];
    return txt.split(/\n\s*\n/).map(p => {
        const refrain = /℟\.?\s*$/.test(p);
        // eigene Nummer („1." / „1)") weg — das Heft nummeriert selbst
        const body = p.replace(/\s*℟\.?\s*$/, '').replace(/^\s*\d+[.)]\s*/, '').trim();
        // Liedstrophen behalten ihre Zeilen, Psalmverse laufen durch
        return body ? { text: keepLines ? body.replace(/[ \t]*\n[ \t]*/g, '\n') : body.replace(/\s*\n\s*/g, ' '), refrain } : null;
    }).filter(Boolean).map((v, i, all) => ({ ...v, n: i + 1, total: all.length }));
}

function composerOf(work, composers) {
    const id = f(work).ComposerID;
    if (!id) return '';
    const c = (composers || []).find(x => String(f(x).ComposerID ?? x.id) === String(id));
    if (!c) return '';
    const n = [f(c).FirstName, f(c).LastName].map(v => String(v || '').trim()).filter(Boolean).join(' ');
    return /anonymous|traditional/i.test(n) ? '' : n;
}

// ============================================================
// DATEN AUS DEM FENSTER
// ============================================================

/** Werte des offenen Fensters (auch ungespeichert), sonst des gespeicherten Dienstes. */
export function collectWorshipAidData(ctx) { return collect(ctx); }
function collect(ctx) {
    const rec = ctx.record || {};
    const get = (k) => rec.fields?.[k] ?? rec[k] ?? '';
    const fields = (ctx.layout?.sections || []).flatMap(s => s.fields || []).filter(x => x.type === 'music-select');
    const val = {};
    for (const fd of fields) {
        const el = document.getElementById(`${ctx.prefix}Details${fd.id}`);
        val[fd.id] = String(el ? el.value : get(fd.dbKey) ?? '').trim();
    }
    // Spalte ohne Feld im Funeral-Layout (Recessional), falls gesetzt
    for (const [id, col] of [['Recessional', 'Recessional']]) {
        if (!val[id] && get(col)) val[id] = String(get(col));
    }
    const label = Object.fromEntries(fields.map(fd => [fd.id, fd.label]));
    // Textfelder des Abschnitts „Worship Aid" (auch ungespeichert)
    const text = (id, col) => String(document.getElementById(`${ctx.prefix}Details${id}`)?.value ?? get(col) ?? '').trim();
    // Hochzeit (22.11.2026): gleiches Heft, Ordnung der Trauung, Namen des Paares statt des Verstorbenen
    const kind = (ctx.layout?.name === 'wedding' || ctx.prefix === 'wedding') ? 'wedding' : 'funeral';
    return { val, label, kind, id: get('id') || rec.id, date: String(get('Datum')).slice(0, 10),
        name: kind === 'wedding' ? text('Couple', 'Couple') : text('Deceased', 'Deceased'),
        attendance: text('ExpectedAttendance', 'ExpectedAttendance'),
        readings: { first: text('Reading1', 'Lesung 1'), second: text('Reading2', 'Lesung 2'), gospel: text('GospelReading', 'Evangelium') },
        gospelVerse: text('FuneralVerse', 'Gospel Verse'),
        layout: parseLayout(get('WorshipAidLayout')) };
}

/** Dienste.WorshipAidLayout (JSON) → {items:{}} */
export function parseLayout(raw) {
    try { const j = typeof raw === 'string' ? JSON.parse(raw || '{}') : (raw || {}); return { items: (j && typeof j.items === 'object' && j.items) || {}, sectionOrder: Array.isArray(j?.sectionOrder) ? j.sectionOrder : null, order: Array.isArray(j?.order) ? j.order : null }; }
    catch { return { items: {} }; }
}

// Melody-Infos und Quell-PDFs je Werk zwischenspeichern (das Studio baut das Heft bei jeder Änderung neu)
const melodyCache = new Map(), sourceCache = new Map();
export function clearWorshipAidCache(workId = null) {
    if (workId == null) { melodyCache.clear(); sourceCache.clear(); return; }
    melodyCache.delete(String(workId)); sourceCache.delete(String(workId));
}
export function melodyInfo(id) {
    id = String(id);
    if (!melodyCache.has(id)) melodyCache.set(id, fetch(`/api/worship-aid-melody.php?work=${encodeURIComponent(id)}`, { credentials: 'same-origin' })
        .then(r => r.ok ? r.json() : null).catch((e) => { logger.warn('[FuneralWorshipAid] melody', id, e); melodyCache.delete(id); return null; }));
    return melodyCache.get(id);
}

// ============================================================
// PDF
// ============================================================

/**
 * @param {object} data  aus collect()
 * @param {object} opts  { name, readings:{first,second,gospel}, placeholders:boolean }
 * @returns {Promise<{blob, fileName, pages}>}
 */
export async function generateFuneralWorshipAid(data, opts = {}) {
    const jsPDF = await loadJsPDF();
    const [works, composers, hymnals] = await Promise.all([dataService.load('Works'), dataService.load('Composer'), dataService.load('Hymnals').catch(() => [])]);
    setOneLicenseHymnals(hymnals);
    setWorkIndex(works);
    const byId = new Map((works || []).map(w => [String(w.id ?? w.WorksID ?? f(w).id), w]));
    const workOf = (v) => (!v || isSentinelValue(v) || Number(v) < 0) ? null : byId.get(String(v)) || null;

    // Melody-Dateien der Gemeindegesänge (api/worship-aid-melody.php): PDF-Seiten mit Ausschnitt ohne weißen Rand —
    // sie kommen als Vektor ins Heft (pdf-lib, nach jsPDF), Bild-Dateien als JPEG
    const melodies = new Map();
    const infos = new Map();   // Werk → Antwort von worship-aid-melody.php (u. a. rows = erkannte Notenzeilen)
    const noNotation = new Set();   // „No notation" (Works.WorshipAidCrop.mode = 'none'): nur die Titelzeile
    // Alleluia-Verse: Noten kommen vom Refrain (Works.AlleluiaRefrain), wie in den Kantoren-PDFs
    const chosen = Object.values(data.val).map(workOf).filter(w => w && isCongregational(w));
    const ids = [...new Set([...chosen, ...chosen.map(w => workOf(f(w).AlleluiaRefrain)).filter(Boolean)].map(w => String(w.id ?? w.WorksID ?? f(w).id)))];
    await Promise.all(ids.map(async (id) => {
        try {
            const j = await melodyInfo(id);
            if (j) infos.set(id, j);
            if (j?.none) noNotation.add(id);
            // maxW: alle Ausschnitte eines Stücks im selben Maßstab (gleich große Notenzeilen)
            if (j?.pages?.length) {
                const maxW = Math.max(...j.pages.map(pg => pg.w));
                melodies.set(id, j.pages.map(pg => ({ ...pg, kind: j.kind, workId: id, maxW, cropped: !!j.cropped })));
            }
        } catch (e) { logger.warn('[FuneralWorshipAid] melody', id, e); }
    }));

    // Liturgie-Schrift fürs ℟ (assets/fonts/liturgy.ttf: „R" = ℟, „V" = ℣ — wie im Textfeld der Psalmen)
    let liturgyFont = null;
    try {
        const buf = new Uint8Array(await (await fetch('/assets/fonts/liturgy.ttf')).arrayBuffer());
        let bin = ''; for (const c of buf) bin += String.fromCharCode(c);
        liturgyFont = btoa(bin);
    } catch (e) { logger.warn('[FuneralWorshipAid] liturgy font', e); }

    // Schrittweise kleiner, bis der Psalm (mit Strophen) ganz auf Seite 1 steht und das Heft höchstens 4 Seiten hat;
    // geht nicht beides, zählt der Psalm auf Seite 1 (Nutzer 25.10.2026), dann die Seitenzahl
    const tries = [];
    const maxPages = worshipAidMaxPages(data.kind);
    // Psalm auf Seite 1 gilt nur bei Beerdigungen — bei Hochzeiten stehen davor zwei Prozessionen und das Gloria
    const psalmOk = (o) => data.kind === 'wedding' || (o.psalmPage ?? 1) === 1;
    for (const s of [1, 0.95, 0.9, 0.85, 0.8, 0.75, 0.7]) {
        const o = build(jsPDF, s, data, opts, { workOf, composers, hymnals, melodies, infos, liturgyFont, noNotation });
        tries.push(o);
        if (psalmOk(o) && o.pages <= maxPages) break;
    }
    // passt nichts ganz: lieber die kürzeste Fassung (bei gleicher Seitenzahl die größte Schrift) als 6 Seiten in voller Größe
    const fewest = (list) => list.reduce((a, b) => (b.pages < a.pages ? b : a), list[0]);
    const out = tries.find(o => psalmOk(o) && o.pages <= maxPages)
        || tries.find(o => o.pages <= maxPages) || fewest(tries);
    const fileName = `Worship-Aid_${data.kind === 'wedding' ? 'Wedding' : 'Funeral'}_${data.date || 'service'}${opts.name ? '_' + opts.name.replace(/[^\w]+/g, '-') : ''}.pdf`;
    const blob = out.placements.length ? await embedMelodies(out.pdf, out.placements) : out.pdf.output('blob');
    return { blob, fileName, pages: out.pages, boxes: out.boxes, vboxes: out.vboxes, spaces: out.spaces, elements: out.elements, scale: out.scale };
}

/** Melody-PDF-Seiten als Vektor in die Plätze setzen, die jsPDF freigelassen hat (gestochen scharf wie das Original). */
async function embedMelodies(jspdf, placements) {
    const { loadPdfLib } = await import('/src/core/archive-completion/pdf-tools.js');
    await loadPdfLib();
    const { PDFDocument } = window.PDFLib;
    const doc = await PDFDocument.load(jspdf.output('arraybuffer'));
    const sources = sourceCache;
    const srcOf = (workId) => {
        if (!sources.has(workId)) sources.set(workId, fetch(`/api/worship-aid-melody.php?work=${encodeURIComponent(workId)}&file=1`, { credentials: 'same-origin' })
            .then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.arrayBuffer(); })
            .then(b => b).catch((e) => { sources.delete(workId); throw e; }));
        return sources.get(workId);
    };
    for (const pl of placements) {
        try {
            const src = await PDFDocument.load(await srcOf(pl.pg.workId), { ignoreEncryption: true });
            const sp = src.getPage(pl.pg.page || 0);
            const cb = sp.getCropBox();
            const left = cb.x + pl.pg.l, top = cb.y + cb.height - pl.pg.t;
            const box = { left, right: Math.min(cb.x + cb.width, left + pl.pg.w), top, bottom: Math.max(cb.y, top - pl.pg.h) };
            const emb = await doc.embedPage(sp, box);
            doc.getPage(pl.page - 1).drawPage(emb, { x: pl.x, y: PAGE_H - pl.y - pl.h, width: pl.w, height: pl.h });
        } catch (e) { logger.warn('[FuneralWorshipAid] embed melody', pl.pg.workId, e); }
    }
    return new Blob([await doc.save()], { type: 'application/pdf' });
}

function build(jsPDF, s, data, opts, lib) {
    const pdf = new jsPDF('p', 'pt', 'letter');
    const { workOf, composers, hymnals, melodies, infos, liturgyFont, noNotation } = lib;
    const wid = (w) => String(w.id ?? w.WorksID ?? f(w).id);
    if (liturgyFont) { pdf.addFileToVFS('liturgy.ttf', liturgyFont); pdf.addFont('liturgy.ttf', 'Liturgy', 'normal'); }
    const placements = [];   // Melody-PDF-Seiten, die embedMelodies() nachträglich einsetzt
    const melodyOf = (w) => (w && melodies?.get(String(w.id ?? w.WorksID ?? f(w).id))) || null;
    const v = data.val;
    const fs = { body: 12 * s, label: 13.5 * s, sub: 9.5 * s, section: 14.5 * s };
    const lh = (size) => size * 1.32;
    const acks = new Map();
    const CREDIT = new Set(['onelicense', 'ccli', 'other']);
    const addAck = (w) => {
        if (!w || !isCongregational(w)) return;
        const entry = entryOf(w);
        const name = f(entry).Title || f(w).Title;
        if (!name || acks.has(name)) return;
        const src = effectiveSource(entry) || effectiveSource(w);
        const line = CREDIT.has(src) ? compactCredit(copyrightBlock(entry) || copyrightBlock(w), src) : '';
        if (line) acks.set(name, { line, source: src });
    };

    const font = (style, size, color = INK) => { pdf.setFont('times', style); pdf.setFontSize(size); pdf.setTextColor(...color); };
    const wrap = (text, width, style, size) => { font(style, size); return pdf.splitTextToSize(plain(text), width); };

    // ---------- Blöcke: jeder misst sich (draw=false) und zeichnet sich ----------
    const blocks = [];
    let section = null;
    // Einstellungen dieser Feier (Worship Aid Studio): je Element ausblenden, umbenennen, Umbruch, Noten/Strophen/Zeilen
    const EDITS = opts.layout?.items || {};
    const ed = (k) => EDITS[k] || {};
    const elements = [];
    let curKey = null;
    const secHidden = () => !!(section && ed('sec:' + section).hidden);
    const secTitle = (t) => String(ed('sec:' + t).label || t).toUpperCase();
    /** Ein Element der Feier: wird gelistet (auch ausgeblendet) und — sichtbar — mit seiner Kennung gezeichnet. */
    const el = (key, meta, fn) => {
        const e = ed(key);
        const hidden = (e.hidden ?? !!meta.defaultHidden) || secHidden();
        elements.push({ key, section, label: meta.label, type: meta.type || 'item', ...meta, hidden, ownHidden: e.hidden ?? !!meta.defaultHidden, sectionHidden: secHidden(), edit: e });
        if (hidden) return;
        const prev = curKey; curKey = key;
        if (e.breakBefore) blocks.push({ kind: 'break', section, key });
        if (Number(e.space)) blocks.push({ kind: 'space', h: Number(e.space), section, key });   // im Studio gezogener Abstand (pt)
        fn(e);
        curKey = prev;
    };
    const sectionBar = (title) => {
        elements.push({ key: 'sec:' + title, section: title, type: 'section', label: title, hidden: secHidden(), ownHidden: secHidden(), edit: ed('sec:' + title) });
        const sp = Number(ed('sec:' + title).space);
        if (!secHidden() && sp) blocks.push({ kind: 'space', h: sp, section: title, key: 'sec:' + title });
        if (!secHidden()) blocks.push({ kind: 'section', title, section: title, key: 'sec:' + title });
    };
    const add = (b) => blocks.push({ ...b, section, key: b.key || curKey });
    /** Ausgewählte Notenzeilen (rows aus worship-aid-melody.php) → Ausschnitte; benachbarte Zeilen werden ein Rahmen. */
    const rowsMelody = (id, keep) => {
        const j = infos?.get(String(id));
        if (!j?.rows?.length || !Array.isArray(keep)) return null;
        const rects = [];
        j.rows.forEach((r, i) => {
            if (!keep.includes(i)) return;
            const last = rects[rects.length - 1];
            if (last && last.i === i - 1 && last.page === r.page) { last.h = r.t + r.h - last.t; last.i = i; }
            else rects.push({ ...r, i });
        });
        if (!rects.length) return [];
        const maxW = Math.max(...rects.map(r => r.w));
        return rects.map(r => ({ page: r.page, l: r.l, t: r.t, w: r.w, h: r.h, kind: 'pdf', workId: String(id), maxW, cropped: true }));
    };

    /** Linke Spalte: Titel + Unterzeilen. Rückgabe Höhe. */
    const leftUsed = new Map();   // Seite → Unterkante von allem, was in der linken Spalte steht (Titel, Balken, Linien)
    const markLeft = (bottom) => { const p = pdf.getNumberOfPages(); leftUsed.set(p, Math.max(leftUsed.get(p) || 0, bottom)); };
    const leftCol = (y, label, subs, draw) => {
        let h = 0;
        const lines = wrap(label, COL_X - LABEL_X - 12, 'bold', fs.label);
        if (draw) { font('bold', fs.label, BLUE); pdf.text(lines, LABEL_X, y); }
        h += lines.length * lh(fs.label);
        for (const sub of subs.filter(Boolean)) {
            const sl = wrap(sub.text, COL_X - LABEL_X - 12, sub.italic ? 'italic' : 'normal', fs.sub);
            if (draw) { font(sub.italic ? 'italic' : 'normal', fs.sub, INK); pdf.text(sl, LABEL_X, y + h - 2 * s); }
            h += sl.length * lh(fs.sub);
        }
        if (draw) markLeft(y + h);
        return h;
    };

    /** Rechte Spalte: Titelzeile (Titel links, Zusatz rechts kursiv). */
    const titleRow = (y, title, right, draw) => {
        font('italic', fs.body);
        const rw = right ? pdf.getTextWidth(plain(right)) + 14 : 0;
        const lines = wrap(title, COL_W - rw, 'normal', fs.body);
        if (draw) {
            font('normal', fs.body); pdf.text(lines, COL_X, y);
            if (right) { font('italic', fs.body); pdf.text(plain(right), R, y, { align: 'right' }); }
        }
        return lines.length * lh(fs.body);
    };

    const placeholder = (y, title, draw) => {
        const h = 58 * s;
        if (draw) {
            pdf.setDrawColor(...BAR); pdf.setLineWidth(0.8); pdf.setLineDashPattern([3, 3], 0);
            pdf.rect(COL_X, y, COL_W, h); pdf.setLineDashPattern([], 0);
            font('italic', fs.sub, GREY);
            pdf.text(plain(`Notation: ${title}`), COL_X + COL_W / 2, y + h / 2 + 3, { align: 'center' });
        }
        return h;
    };

    /** Melody-Seite als Bild in der rechten Spalte — höchstens eine Seitenhöhe. */
    const IMG_MAX_H = BOTTOM - (L + 10 + 30) - 8;
    const image = (y, pg, draw) => {
        const k = Math.min(1, COL_W * Math.min(1, 0.6 + 0.4 * s) / (pg.maxW || pg.w));
        let w = pg.w * k, h = pg.h * k;
        if (h > IMG_MAX_H) { h = IMG_MAX_H; w = h * pg.w / pg.h; }
        if (draw && pg.kind === 'pdf') placements.push({ page: pdf.getNumberOfPages(), x: COL_X, y, w, h, pg });
        else if (draw) pdf.addImage(pg.src, 'JPEG', COL_X, y, w, h);
        return h;
    };

    /** Strophen als nummerierte Absätze, Kehrvers-Zeichen blau. */
    // Einzelne Strophen frei verschieben (Studio: Doppelklick + Ziehen): items[key].verseOffsets = {Nr: {dx, dy}} in pt
    let drawKey = null;   // Element, das gerade gezeichnet wird (setzt die Satzschleife)
    const vOff = (n) => { const o = ed(drawKey)?.verseOffsets?.[n]; return o ? [Number(o.dx) || 0, Number(o.dy) || 0] : [0, 0]; };
    const vBox = (n, x, top, w, h) => { if (drawKey) vboxes.push({ key: `${drawKey}#v${n}`, parent: drawKey, n, page: pdf.getNumberOfPages(), x, w, top, bottom: top + h }); };
    const vboxes = [];
    const verses = (y, list, psalm, draw) => {
        let h = 0;
        const numbered = list.length > 1 || psalm || (list[0]?.total || 1) > 1;
        list.forEach((vv, i) => {
            const ind = numbered ? 16 * s : 0;
            const text = vv.text + (vv.refrain ? '  ' : '');
            const lines = wrap(text, COL_W - ind - (vv.refrain ? 16 : 0), 'normal', fs.body);
            if (draw) {
                const nn = vv.n ?? i + 1, [dx, dy] = vOff(nn), X = COL_X + dx, Y = y + h + dy;
                font('normal', fs.body * 0.85); if (numbered) pdf.text(`${nn}.`, X, Y);
                font('normal', fs.body); pdf.text(lines, X + ind, Y);
                if (vv.refrain) {
                    const last = lines[lines.length - 1];
                    const x = X + ind + pdf.getTextWidth(last) + 4;
                    // ℟ aus der Liturgie-Schrift (sonst „R." fett)
                    if (liturgyFont) { pdf.setFont('Liturgy', 'normal'); pdf.setFontSize(fs.body * 1.05); pdf.setTextColor(...BLUE); pdf.text('R.', x, Y + (lines.length - 1) * lh(fs.body)); }
                    else { font('bold', fs.body * 0.9, BLUE); pdf.text('R.', x, Y + (lines.length - 1) * lh(fs.body)); }
                }
                vBox(nn, X - 4, Y - fs.body, COL_W + 8, lines.length * lh(fs.body) + 3);
            }
            h += lines.length * lh(fs.body) + 5 * s;
        });
        return h;
    };

    /** Psalm-Strophen zweispaltig über die ganze Breite (linke Spalte mitbenutzt), nummeriert, ℟ blau. */
    const versesWide = (y, list, draw, x0 = LABEL_X) => {
        const GUT = 18, cw = (R - x0 - GUT) / 2, size = fs.body * 0.92, ind = 14 * s, step = lh(size);
        const lay = list.map(vv => wrap(vv.text, cw - ind - (vv.refrain ? 16 : 0), 'normal', size));
        const hOf = (ls) => ls.length * step + 5 * s;
        const total = lay.reduce((a, ls) => a + hOf(ls), 0);
        // Spalten ausgleichen: erste Spalte, bis sie die Hälfte erreicht
        let split = lay.length, acc = 0;
        for (let i = 0; i < lay.length; i++) { if (acc + hOf(lay[i]) / 2 > total / 2 && i > 0) { split = i; break; } acc += hOf(lay[i]); }
        let hl = 0, hr = 0;
        lay.forEach((ls, i) => {
            const right = i >= split, nn = list[i].n ?? i + 1, [dx, dy] = draw ? vOff(nn) : [0, 0];
            const x = (right ? x0 + cw + GUT : x0) + dx, yy = y + (right ? hr : hl) + dy;
            if (draw) {
                vBox(nn, x - 4, yy - size, cw + 8, ls.length * step + 3);
                font('normal', size * 0.85); pdf.text(`${list[i].n ?? i + 1}.`, x, yy);
                font('normal', size); pdf.text(ls, x + ind, yy);
                if (list[i].refrain) {
                    const rx = x + ind + pdf.getTextWidth(ls[ls.length - 1]) + 4, ry = yy + (ls.length - 1) * step;
                    if (liturgyFont) { pdf.setFont('Liturgy', 'normal'); pdf.setFontSize(size * 1.05); pdf.setTextColor(...BLUE); pdf.text('R.', rx, ry); }
                    else { font('bold', size * 0.9, BLUE); pdf.text('R.', rx, ry); }
                }
            }
            if (right) hr += hOf(ls); else hl += hOf(ls);
        });
        if (draw && x0 < COL_X) markLeft(y + Math.max(hl, hr));
        return Math.max(hl, hr);
    };

    /** Zwei Sprachen nebeneinander in der rechten Spalte: links Original, rechts Übersetzung (kursiv). */
    const bilingual = (y, left, right, draw) => {
        const GUT = 14, cw = (COL_W - GUT) / 2, size = fs.body * 0.92, step = lh(size);
        const lw = left.flatMap(l => wrap(l, cw, 'normal', size)), rw = right.flatMap(l => wrap(l, cw, 'italic', size));
        if (draw) { font('normal', size); pdf.text(lw, COL_X, y); font('italic', size); pdf.text(rw, COL_X + cw + GUT, y); }
        return Math.max(lw.length, rw.length) * step;
    };

    /** Liedstrophen unter den Noten in der rechten Spalte (nie im linken Rand, Nutzer 16.12.2026): bis 2 Strophen nebeneinander, sonst zweispaltig ausgeglichen. */
    const versesCols = (y, list, draw) => {
        if (list.length > 2) return versesWide(y, list, draw, COL_X);
        const n = list.length, GUT = 18, cw = (R - COL_X - GUT * (n - 1)) / n, size = fs.body * 0.92, ind = 14 * s, step = lh(size);
        let h = 0;
        list.forEach((vv, i) => {
            const x = COL_X + i * (cw + GUT);
            const ls = wrap(vv.text, cw - ((n > 1 || (vv.total || 1) > 1) ? ind : 0), 'normal', size);
            const num = n > 1 || (vv.total || 1) > 1;
            if (draw) {
                const nn = vv.n ?? i + 1, [dx, dy] = vOff(nn), X = x + dx, Y = y + dy;
                font('normal', size * 0.85); if (num) pdf.text(`${nn}.`, X, Y); font('normal', size); pdf.text(ls, X + (num ? ind : 0), Y);
                vBox(nn, X - 4, Y - size, cw + 8, ls.length * step + 3);
            }
            h = Math.max(h, ls.length * step);
        });
        return h;
    };

    const textLines = (y, lines, draw) => {
        let h = 0;
        for (const ln of lines) {
            if (!ln) { h += lh(fs.body) * 0.5; continue; }
            const w = wrap(ln, COL_W, 'normal', fs.body);
            if (draw) { font('normal', fs.body); pdf.text(w, COL_X + (ln.startsWith('   ') ? 14 : 0), y + h); }
            h += w.length * lh(fs.body);
        }
        return h;
    };

    // Inhaltstypen
    const keyOf = (label) => String(label).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const labelOnly = (label, subs = [], key = keyOf(label)) => el(key, { label }, (e) => {
        const lbl = e.label || label;
        add({ kind: 'item', render: (y, d) => leftCol(y, lbl, subs, d) });
    });
    const textItem = (label, subs, lines) => add({ kind: 'item', render: (y, d) => Math.max(leftCol(y, label, subs, d), textLines(y, lines, d)) });
    /** Ein Musikstück: Gemeindegesang mit Noten-Platz und Strophen, sonst Titelzeile mit Komponist. */
    /** Vers des Kantors unter dem Alleluia: kursiv, am Ende das ℟ (wie im Bulletin). */
    const cantorVerse = (y, text, draw) => {
        const size = fs.body, lines = wrap(text, COL_W - 18, 'italic', size);
        if (draw) {
            font('italic', size); pdf.text(lines, COL_X, y);
            const rx = COL_X + pdf.getTextWidth(lines[lines.length - 1]) + 4, ry = y + (lines.length - 1) * lh(size);
            if (liturgyFont) { pdf.setFont('Liturgy', 'normal'); pdf.setFontSize(size * 1.05); pdf.setTextColor(...BLUE); pdf.text('R.', rx, ry); }
            else { font('bold', size * 0.9, BLUE); pdf.text('R.', rx, ry); }
        }
        return lines.length * lh(size);
    };

    /** Wechselgebet: V Priester (normal), R Gemeinde (fett) in der rechten Spalte. */
    let usedIcel = false;
    const dialog = (y, lines, draw) => {
        let h = 0;
        const size = fs.body, ind = 17 * s;
        for (const [who, text] of lines) {
            const bold = who === 'R';
            const ls = wrap(text, COL_W - ind, bold ? 'bold' : 'normal', size);
            if (draw) {
                if (liturgyFont) { pdf.setFont('Liturgy', 'normal'); pdf.setFontSize(size * 1.05); pdf.setTextColor(...BLUE); pdf.text(who === 'R' ? 'R' : 'V', COL_X, y + h); }
                else { font('bold', size * 0.9, BLUE); pdf.text(who === 'R' ? 'R.' : 'V.', COL_X, y + h); }
                font(bold ? 'bold' : 'normal', size, INK); pdf.text(ls, COL_X + ind, y + h);
            }
            h += ls.length * lh(size) + 3 * s;
        }
        return h - 3 * s;
    };
    const respItem = (label, lines) => (e) => { usedIcel = true; add({ kind: 'item', render: (y, d) => Math.max(leftCol(y, e.label || label, [], d), dialog(y, lines, d)) }); };
    const responses = (key, label, lines, extra = {}) => el(key, { label, type: 'responses', title: 'spoken responses', ...extra }, respItem(label, lines));

    const music = (key, label0, value, mo = {}) => {
        if (!value) return;
        if (isSentinelValue(value) || Number(value) < 0) {
            const t = sentinelLabel(value) || 'Instrumental';
            el(key, { label: label0, type: 'music', title: t }, (e) => {
                const label = e.label || label0;
                add({ kind: 'item', render: (y, d) => Math.max(leftCol(y, label, [], d), titleRow(y, t, '', d)) });
            });
            return;
        }
        const w = workOf(value);
        if (!w) return;
        const refrain0 = workOf(f(w).AlleluiaRefrain);
        const src0 = melodyOf(w) ? w : (melodyOf(refrain0) ? refrain0 : null);
        const vsAll = versesOf(w, { keepLines: !mo.psalm });
        const meta = { label: label0, type: 'music', title: String(f(w).Title || '').trim(), workId: wid(w),
            congregational: isCongregational(w), psalm: !!mo.psalm,
            notationWork: src0 ? wid(src0) : null, rows: src0 ? (infos?.get(wid(src0))?.rows?.length || 0) : 0,
            canHead: !!(src0 && Object.keys(infos?.get(wid(src0))?.heads || {}).length),
            verses: vsAll.map(x => ({ n: x.n, text: x.text.replace(/\s+/g, ' ').slice(0, 60) })) };
        el(key, meta, (e) => musicBody(e.label || label0, w, { ...mo, edit: e }));
    };
    const musicBody = (label, w, { psalm = false, verse = '', before = [], after = [], edit = {} } = {}) => {
        // links weitere Titel über/unter dem Stück (Final Commendation: Invitation → Song of Farewell → Prayer)
        const stack = (y, lbl, subs, d) => {
            let h = 0;
            for (const t of before) h += leftCol(y + h, t, [], d) + 8 * s;
            h += leftCol(y + h, lbl, subs, d);
            for (const t of after) h += 8 * s + leftCol(y + h + 8 * s, t, [], d);
            return h;
        };
        const title = String(f(w).Title || '').trim();
        const comp = composerOf(w, composers);
        const refrain = workOf(f(w).AlleluiaRefrain);   // Alleluia-Vers → Noten des Refrains
        addAck(w); addAck(refrain);
        if (!isCongregational(w)) {
            add({ kind: 'item', render: (y, d) => Math.max(stack(y, label, [], d), titleRow(y, title, comp, d)) });
            return;
        }
        if (noNotation?.has(wid(w)) || (refrain && noNotation?.has(wid(refrain)))) {   // „No notation": nur die Titelzeile
            // In paradisum: darunter Latein links, Englisch rechts (Nutzer 25.10.2026)
            const bi = /^\s*in\s+parad[ií]sum\b/i.test(title) ? IN_PARADISUM : null;
            add({ kind: 'item', render: (y, d) => {
                let h = titleRow(y, title, '', d);
                if (bi) h += 6 * s + bilingual(y + h + 6 * s, bi.la, bi.en, d);
                return Math.max(stack(y, label, [], d), h);
            } });
            return;
        }
        const ps = psalm ? /Psalm\s+(\d+)/i.exec(title) : null;
        const lbl = (ps && !edit.label) ? `Psalm ${ps[1]}` : label;
        const vsAll = versesOf(w, { keepLines: !psalm });
        const vs = Array.isArray(edit.verses) ? vsAll.filter(x => edit.verses.includes(x.n)) : vsAll;
        let mel = melodyOf(w) || melodyOf(refrain);
        const srcW = melodyOf(w) ? w : refrain;
        if (mel && Array.isArray(edit.rows)) { const rm = rowsMelody(wid(srcW), edit.rows); if (rm) mel = rm.length ? rm : null; }
        const noNotes = edit.notation === false || (Array.isArray(edit.rows) && !mel);
        if (noNotes) mel = null;
        if (mel && edit.noHead) mel = trimHead(mel, wid(srcW));   // Überschrift über den Noten weglassen (auch bei Liedern, 21.11.2026)
        const ph = opts.placeholders && !noNotes;
        // Strophen als Text zum Ausschnitt (z. B. nur Kehrvers) — die ganze Melody-Seite hat sie meist schon
        const textVerses = !verse && vs.length && mel && mel[0].cropped;
        if (psalm) {
            // Psalm als ein Block: Kehrvers-Noten rechts, Strophen zweispaltig über die ganze Breite darunter
            const withVerses = vs.length && (!mel || mel[0].cropped);
            add({ kind: 'item', psalm: true, render: (y, d) => {
                const left = leftCol(y, lbl, [], d);
                let h = mel ? image(y - 10 * s, mel[0], d) - 6 * s : ph ? placeholder(y - 10 * s, title, d) : (noNotes ? titleRow(y, title, '', d) : 0);
                h = Math.max(left, h);
                if (withVerses) h += 20 * s + versesWide(y + h + 20 * s, vs, d);   // eine Leerzeile unter den Noten
                return h;
            } });
            for (const pg of (mel || []).slice(1)) add({ kind: 'item', render: (y, d) => image(y - 10 * s, pg, d) });
            return;
        }
        add({ kind: 'item', render: (y, d) => {
            const left = stack(y, lbl, [], d);   // links nie der Komponist (Nutzer 25.10.2026)
            // Mit Noten (oder Platzhalter) keine Titelzeile und keine Gesangbuchnummer — der Titel steht in den Noten (Nutzer 25.10.2026)
            let h = (mel || ph || (ps && !noNotes)) ? 0 : titleRow(y, title, '', d);
            if (mel) h += image(y - 10 * s, mel[0], d) + 2 * s;
            else if (ph) h += placeholder(y - 10 * s, title, d) + 6 * s;
            if (textVerses && mel.length === 1) h += 16 * s + versesCols(y + h + 16 * s, vs, d);   // gleich unter den Noten, ein Block
            if (verse) h += 6 * s + cantorVerse(y + h + 6 * s, verse, d);   // Alleluia: Vers des Kantors
            else if (vs.length && !mel) h += verses(y + h + 4 * s, vs, psalm, d) + 4 * s;   // ohne Melody-Datei
            return Math.max(left, h);
        } });
        // weitere Seiten der Melody-Datei
        for (const pg of (mel || []).slice(1)) add({ kind: 'item', render: (y, d) => image(y - 10 * s, pg, d) });
        // Strophen aus dem Textfeld nur zum Ausschnitt (z. B. nur Kehrvers) — die ganze Melody-Seite hat sie meist schon
        if (textVerses && mel.length > 1) add({ kind: 'item', render: (y, d) => versesCols(y, vs, d) });   // nach dem letzten Rahmen
    };
    /** Messteil: Melody-Datei, sonst der Text. */
    /** Überschrift über den Noten weglassen (z. B. „Holy" + „Mass of Creation"): erster Ausschnitt beginnt erst bei den Noten. */
    const trimHead = (mel, id) => {
        const hd = infos?.get(String(id))?.heads;
        if (!mel || !hd) return mel;
        let done = false;
        return mel.map(pg => {
            const t = hd[pg.page];
            if (done || t == null || !(pg.t < t && t < pg.t + pg.h)) return pg;
            done = true;
            return { ...pg, t, h: pg.t + pg.h - t };
        });
    };
    const massPart = (label0, subs, value, lines, e = {}, key = '') => {
        const label = e.label || label0;
        const w = workOf(value);
        let mel = e.notation === false ? null : melodyOf(w);
        if (mel && Array.isArray(e.rows) && w) { const rm = rowsMelody(wid(w), e.rows); if (rm) mel = rm.length ? rm : null; }
        if (mel && w && (e.noHead ?? key === 'mass:Holy')) mel = trimHead(mel, wid(w));   // beim Holy nie die Überschrift (Nutzer 20.11.2026)
        if (!mel) { textItem(label, subs, lines); return; }
        add({ kind: 'item', render: (y, d) => Math.max(leftCol(y, label, subs, d), image(y - 10 * s, mel[0], d)) });
        for (const pg of mel.slice(1)) add({ kind: 'item', render: (y, d) => image(y - 10 * s, pg, d) });
    };
    const massMeta = (label, value) => {
        const w = workOf(value);
        return { label, type: 'mass', title: w ? String(f(w).Title || '') : '', workId: w ? wid(w) : null,
            notationWork: w && melodyOf(w) ? wid(w) : null, rows: w && melodyOf(w) ? (infos?.get(wid(w))?.rows?.length || 0) : 0,
            canHead: !!(w && melodyOf(w) && Object.keys(infos?.get(wid(w))?.heads || {}).length) };
    };
    /** Lesung: links Titel + Stelle, rechts die Antworten (Nutzer 20.11.2026). */
    const EVANGELIST = [[/^(mt|matt?h?ew)/i, 'Matthew'], [/^(mk|mar[ck])/i, 'Mark'], [/^(lk|luke?)/i, 'Luke'], [/^(jn|john)/i, 'John']];
    const reading = (label, cite, key) => {
        const gospel = key === 'reading:gospel';
        const who = gospel ? (EVANGELIST.find(([re]) => re.test(String(cite || '').trim()))?.[1] || 'N') : '';
        const lines = gospel ? RESPONSES.gospel(who) : RESPONSES.reading;
        el(key, { label, type: 'responses', title: cite || 'responses' }, (e) => {
            usedIcel = true;
            const subs = [cite ? { text: cite } : null];
            add({ kind: 'item', render: (y, d) => Math.max(leftCol(y, e.label || label, subs, d), dialog(y, lines, d)) });
        });
    };
    const rule = () => add({ kind: 'rule' });

    const massWork = workOf(v.Holy) || workOf(v.MysteryOfFaith) || workOf(v.Agnus) || workOf(v.Amen);
    const setting = massWork ? (entryOf(massWork) !== massWork ? entryOf(massWork) : null) : null;
    const isMass = !!(v.Holy || v.MysteryOfFaith || v.Agnus || v.HymnCommunion);

    /** Eucharistiefeier (Begräbnismesse und Brautmesse). */
    const eucharist = (wedding = false) => {
        section = 'LITURGY OF THE EUCHARIST'; sectionBar(section);
        music('music:HymnOffertory', 'Preparation of the Gifts', v.HymnOffertory);
        // gesprochen nur ohne Lied — mit Lied standardmäßig ausgeblendet
        responses('resp:gifts', 'Preparation of the Gifts', RESPONSES.gifts, { defaultHidden: !!v.HymnOffertory });
        responses('resp:orate', 'Prayer over the Offerings', RESPONSES.orate);
        const setSubs = [];   // Name der Messvertonung nie anzeigen (Nutzer 20.11.2026)
        const parts = [];
        const rp = (key, label, lines) => ({ key, meta: { label, type: 'responses', title: 'spoken responses' }, run: respItem(label, lines) });
        parts.push(rp('resp:preface', 'Preface Dialogue', RESPONSES.preface));
        const mp = (key, label, value, subs, lines) => ({ key, meta: { ...massMeta(label, value), noHeadDefault: key === 'mass:Holy' }, run: (e) => massPart(label, subs, value, lines, e, key) });
        if (v.Holy) parts.push(mp('mass:Holy', 'Holy, Holy', v.Holy, setSubs, TEXTS.Holy));
        if (v.MysteryOfFaith) {
            const mpk = String(f(workOf(v.MysteryOfFaith)).MassPart || f(workOf(v.MysteryOfFaith)).Title || '');
            const k = /\bC\b/.test(mpk) ? 'MysteryC' : /\bB\b/.test(mpk) ? 'MysteryB' : 'MysteryA';
            parts.push(mp('mass:MysteryOfFaith', 'Mystery of Faith', v.MysteryOfFaith, v.Holy ? [] : setSubs, TEXTS[k]));
        }
        if (v.Amen) parts.push(mp('mass:Amen', 'Amen', v.Amen, v.Holy || v.MysteryOfFaith ? [] : setSubs, TEXTS.Amen));
        // Vaterunser: nur der Titel (Nutzer 25.10.2026), rechts die Antwort der Gemeinde nach dem Embolismus
        parts.push({ key: 'lord-s-prayer', meta: { label: 'Lord’s Prayer', type: 'responses', title: 'doxology', canFull: true },
            run: (e) => respItem('Lord’s Prayer', e.fullText ? RESPONSES.lordsPrayer : RESPONSES.doxology)(e) });
        // Hochzeit: Brautsegen nach dem Vaterunser, vor dem Friedensgruß
        if (wedding) parts.push({ key: 'nuptial-blessing', meta: { label: 'Nuptial Blessing' },
            run: (e) => add({ kind: 'item', render: (y, d) => leftCol(y, e.label || 'Nuptial Blessing', [], d) }) });
        parts.push(rp('resp:peace', 'Sign of Peace', RESPONSES.peace));
        if (v.Agnus) parts.push(mp('mass:Agnus', 'Lamb of God', v.Agnus, [], TEXTS.Agnus));
        parts.push(rp('resp:communion', 'Invitation to Communion', RESPONSES.communion));
        let first = true;
        parts.forEach((p) => {
            el(p.key, p.meta, (e) => {
                if (!first) rule();
                p.run(e);
                first = false;
            });
        });
        for (const k of ['Holy', 'MysteryOfFaith', 'Amen', 'Agnus']) addAck(workOf(v[k]));
        music('music:HymnCommunion', data.label.HymnCommunion || 'Communion', v.HymnCommunion);
    };

    if (data.kind === 'wedding') {
        // ---------- Trauung (Order of Celebrating Matrimony, 2016) — Brautmesse oder Trauung im Wortgottesdienst ----------
        section = 'INTRODUCTORY RITES'; sectionBar(section);
        music('music:Processional', data.label.Processional || 'Procession of the Bridal Party', v.Processional);
        music('music:ProcessionBride', data.label.ProcessionBride || 'Procession of the Bride', v.ProcessionBride);
        responses('resp:cross', 'Sign of the Cross', RESPONSES.cross);
        music('music:Gloria', data.label.Gloria || 'Gloria', v.Gloria);
        labelOnly('Collect');

        section = 'LITURGY OF THE WORD'; sectionBar(section);
        reading('First Reading', opts.readings?.first, 'reading:first');
        music('music:Psalm', 'Responsorial Psalm', v.Psalm, { psalm: true });
        reading('Second Reading', opts.readings?.second, 'reading:second');
        const accl = workOf(v.Alleluia);
        music('music:Alleluia', data.label.Alleluia || 'Gospel Acclamation', v.Alleluia, { verse: data.gospelVerse || (accl ? versesOf(accl).map(x => x.text).join(' ') : '') });
        reading('Gospel Reading', opts.readings?.gospel, 'reading:gospel');
        labelOnly('Homily');

        section = 'THE CELEBRATION OF MATRIMONY'; sectionBar(section);
        labelOnly('Questions before the Consent');
        labelOnly('Consent');
        responses('resp:consent', 'Reception of the Consent', WEDDING_RESPONSES.consent);
        responses('resp:rings', 'Blessing and Giving of Rings', WEDDING_RESPONSES.rings);
        labelOnly('Universal Prayer');
        if (!isMass) {
            // Trauung ohne Messe: Vaterunser und Brautsegen gehören zur Trauung
            el('lord-s-prayer', { label: 'Lord’s Prayer', type: 'responses', title: 'doxology', canFull: true },
                (e) => respItem('Lord’s Prayer', e.fullText ? RESPONSES.lordsPrayer : RESPONSES.doxology)(e));
            labelOnly('Nuptial Blessing');
        }

        if (isMass) eucharist(true);

        section = 'CONCLUDING RITES'; sectionBar(section);
        music('music:PresentationFlowers', data.label.PresentationFlowers || 'Marian Tribute', v.PresentationFlowers);
        responses('resp:blessing', 'Blessing', RESPONSES.blessing);
        music('music:Recessional', data.label.Recessional || 'Recessional', v.Recessional);
    } else {
        // ---------- Ordnung der Begräbnismesse (Order of Christian Funerals) ----------
        section = 'INTRODUCTORY RITES'; sectionBar(section);
        responses('resp:cross', 'Sign of the Cross', RESPONSES.cross);   // ganz oben (Nutzer 20.11.2026)
        labelOnly('Reception of the Body');
        // keine Procession im Heft — nach Reception of the Body kommt immer gleich die Opening Hymn (Nutzer 20.11.2026)
        music('music:HymnOpen', data.label.HymnOpen || 'Opening Hymn', v.HymnOpen);

        section = 'LITURGY OF THE WORD'; sectionBar(section);
        reading('First Reading', opts.readings?.first, 'reading:first');
        music('music:Psalm', 'Responsorial Psalm', v.Psalm, { psalm: true });
        reading('Second Reading', opts.readings?.second, 'reading:second');
        // Vers des Kantors: Feld „Gospel Verse" im Fenster, sonst der Vers am Alleluia-Werk (Works.Verses)
        const accl = workOf(v.Alleluia);
        music('music:Alleluia', data.label.Alleluia || 'Gospel Acclamation', v.Alleluia, { verse: data.gospelVerse || (accl ? versesOf(accl).map(x => x.text).join(' ') : '') });
        reading('Gospel Reading', opts.readings?.gospel, 'reading:gospel');
        labelOnly('Homily');
        labelOnly('Universal Prayer');

        if (isMass) eucharist(false);

        section = 'FINAL COMMENDATION'; sectionBar(section);
        // Noten des Song of Farewell beginnen auf der Höhe von „Invitation to Prayer" (Nutzer 25.10.2026)
        // Prayer of Commendation folgt dem Lied — unter den Noten
        if (v.SongOfFarewell) music('music:SongOfFarewell', data.label.SongOfFarewell || 'Song of Farewell', v.SongOfFarewell, { before: ['Invitation to Prayer'] });
        else labelOnly('Invitation to Prayer');
        labelOnly('Prayer of Commendation');
        responses('resp:blessing', 'Blessing', RESPONSES.blessing);

        section = 'PROCESSION TO THE PLACE OF COMMITTAL'; sectionBar(section);
        music('music:HymnClose', data.label.HymnClose || 'Closing Hymn', v.HymnClose);
        music('music:Recessional', 'Recessional', v.Recessional);
    }

    // ---------- Setzen ----------
    let page = 1, y = 0;
    const header = () => {
        const top = L, h = 36;
        pdf.setFillColor(...BLUE);
        pdf.rect(L, top, 188, h, 'F');
        pdf.rect(L + 190, top, R - L - 190, h, 'F');
        font('bold', 22, [255, 255, 255]);
        pdf.text('WORSHIP AID', L + 94, top + h / 2 + 7.5, { align: 'center' });
        const when = data.date ? formatDay(data.date, 'medium').toUpperCase() : '';
        const rite = data.kind === 'wedding' ? (isMass ? 'NUPTIAL MASS' : 'CELEBRATION OF MATRIMONY')
            : (isMass ? 'MASS OF CHRISTIAN BURIAL' : 'FUNERAL LITURGY');
        const line1 = plain([when, rite].filter(Boolean).join('  |  '));
        const cx = L + 190 + (R - L - 190) / 2;
        if (opts.name) {
            font('bold', 12.5, [255, 255, 255]); pdf.text(line1, cx, top + 15, { align: 'center' });
            font('normal', 10.5, [255, 255, 255]); pdf.text(plain(data.kind === 'wedding' ? opts.name : `In loving memory of ${opts.name}`), cx, top + 29, { align: 'center' });
        } else {
            font('bold', 12.5, [255, 255, 255]); pdf.text(line1, cx, top + h / 2 + 4.5, { align: 'center' });
        }
        y = top + h + 26;
    };
    const drawSection = (title0) => {
        const title = secTitle(title0);
        font('normal', fs.section, BLUE);
        pdf.setCharSpace(2.4 * s);
        const tw = pdf.getTextWidth(title) + title.length * 2.4 * s;
        pdf.text(title, LABEL_X, y);
        pdf.setCharSpace(0);
        pdf.setFillColor(...BAR);
        pdf.rect(L, y - 9 * s, 15, 9 * s, 'F');
        pdf.rect(LABEL_X + tw + 6, y - 9 * s, R - (LABEL_X + tw + 6), 9 * s, 'F');
        markLeft(y + 4);
        y += 25 * s;
    };
    const pageNo = () => { font('normal', 10, INK); pdf.text(String(page), PAGE_W / 2, PAGE_NO_Y, { align: 'center' }); };
    // Trennlinien nur zwischen zwei Einträgen — nie direkt unter einer Rubrik-Überschrift oder oben auf der Seite (Nutzer 21.11.2026)
    let lastKind = 'top';
    const newPage = (sec) => { pageNo(); pdf.addPage(); page++; y = L + 10; lastKind = 'top'; if (sec) { drawSection(sec); lastKind = 'section'; } };

    // Rubriken umsortieren (Studio: Pfeile hoch/runter): Blöcke je Rubrik als Gruppe in die gewünschte Reihenfolge
    const order = opts.layout?.sectionOrder;
    let seq = blocks, elementsOut = elements;
    if (Array.isArray(order) && order.length) {
        const sortGroups = (list, secOf) => {
            const groups = new Map();
            for (const x of list) { const k = secOf(x) || ''; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(x); }
            const keys = [...groups.keys()];
            const final = [...order.filter(k => groups.has(k)), ...keys.filter(k => !order.includes(k))];
            return final.flatMap(k => groups.get(k));
        };
        seq = sortGroups(blocks, b => b.section);
        elementsOut = sortGroups(elements, e => e.section);
    }
    // Elemente frei verschieben (Studio: „Move"-Griff / Liste ziehen, 21.11.2026): layout.order = alle Schlüssel in
    // Wunschreihenfolge. Neue, dort noch fehlende Elemente bleiben hinter ihrem bisherigen Vorgänger.
    const itemOrder = opts.layout?.order;
    if (Array.isArray(itemOrder) && itemOrder.length) {
        const rank = new Map(itemOrder.map((k, i) => [k, i]));
        const reorder = (list, keyOf) => {
            const byKey = new Map(), seqKeys = [];
            let lastKey;
            for (const x of list) {
                let k = keyOf(x);
                if (k == null && seqKeys.length) k = lastKey;   // Blöcke ohne Kennung gehören zum Element davor
                lastKey = k;
                if (!byKey.has(k)) { byKey.set(k, []); seqKeys.push(k); }
                byKey.get(k).push(x);
            }
            const result = seqKeys.filter(k => rank.has(k)).sort((a, b) => rank.get(a) - rank.get(b));
            seqKeys.forEach((k, i) => {
                if (rank.has(k)) return;
                const at = i ? result.indexOf(seqKeys[i - 1]) : -1;
                result.splice(at + 1, 0, k);
            });
            return result.flatMap(k => byKey.get(k));
        };
        seq = reorder(seq, b => b.key);
        elementsOut = reorder(elementsOut, e => e.key);
        // Rubrik eines verschobenen Elements = die Rubrik, unter der es jetzt steht
        let sec = null;
        seq = seq.map(b => { if (String(b.key || '').startsWith('sec:')) sec = b.key.slice(4); return sec && b.section !== sec ? { ...b, section: sec } : b; });
        sec = null;
        elementsOut = elementsOut.map(e => { if (e.type === 'section') { sec = e.section; return e; } return sec && e.section !== sec ? { ...e, section: sec } : e; });
    }

    const GAP = 12 * s;
    const PAGE_TOP0 = L + 10, FIRST_Y = L + 36 + 26;
    // Gezogene Abstände nutzen nur den freien Platz am Ende ihrer Seite — sie verschieben nie etwas auf die nächste Seite.
    // Dazu einmal ohne Abstände paginieren (gleiche Regeln wie unten), dann je Seite den Rest verteilen.
    // gezogener Abstand vor einem Eintrag mit Trennlinie: zwischen Linie und Eintrag, nicht über der Linie
    for (let i = 0; i + 1 < seq.length; i++) {
        if (seq[i].kind === 'space' && seq[i + 1].kind === 'rule') { if (seq === blocks) seq = [...blocks]; [seq[i], seq[i + 1]] = [seq[i + 1], seq[i]]; i++; }
    }
    {
        let p = 1, yy = FIRST_Y;
        const ruleAt = new Map();   // Block-Index → Seite (gezeichnete Trennlinien)
        const ends = new Map(), at = new Map();   // Seite → y nach dem letzten Block; Block-Index → {page, first}
        let firstOnPage = true;
        let simLast = 'top';
        const np = (sec) => { ends.set(p, yy); p++; yy = PAGE_TOP0 + (sec ? 25 * s : 0); firstOnPage = true; simLast = sec ? 'section' : 'top'; };
        seq.forEach((b, i) => {
            if (b.kind === 'space') return;
            if (b.kind === 'break') { if (yy > PAGE_TOP0 + 30) np(b.section); return; }
            if (b.kind === 'section') {
                const next = seq.slice(i + 1).find(x => x.kind !== 'space');
                if (yy + 25 * s + (next && next.render ? next.render(0, false) : 0) > BOTTOM) np(null);
                at.set(i, { page: p, first: firstOnPage }); firstOnPage = false; yy += 25 * s; simLast = 'section'; return;
            }
            if (b.kind === 'rule') { if (yy + 10 > BOTTOM || simLast !== 'item') return; ruleAt.set(i, p); yy += 12 * s; simLast = 'rule'; return; }
            const h = b.render(0, false);
            if (yy + h > BOTTOM) np(b.section);
            at.set(i, { page: p, first: firstOnPage }); firstOnPage = false; yy += h + GAP; simLast = 'item';
        });
        ends.set(p, yy);
        const free = new Map([...ends].map(([pg, e]) => [pg, Math.max(0, BOTTOM - (e - GAP))]));
        // erst die negativen Abstände (geben Platz frei, z. B. Ausgleich beim Ziehen), dann die positiven
        const spaceAt = (i) => at.get(seq.findIndex((x, k) => k > i && x.kind !== 'space' && x.kind !== 'break' && x.kind !== 'rule'));
        for (const neg of [true, false]) seq.forEach((b, i) => {
            if (b.kind !== 'space' || (b.h <= 0) !== neg) return;
            const pos = spaceAt(i);
            if (!pos || pos.first) { b.eff = 0; return; }   // landet oben auf einer Seite: kein Abstand
            if (neg) { b.eff = b.h; free.set(pos.page, (free.get(pos.page) || 0) - b.h); return; }
            b.eff = Math.min(b.h, free.get(pos.page) || 0);
            free.set(pos.page, (free.get(pos.page) || 0) - b.eff);
        });
        // restlichen freien Platz einer Seite unter die Trennlinien verteilen (höchstens 12 pt je Linie) — Luft zum nächsten Punkt
        const perPage = new Map();
        for (const pg of ruleAt.values()) perPage.set(pg, (perPage.get(pg) || 0) + 1);
        for (const [i, pg] of ruleAt) seq[i].extra = Math.max(0, Math.min(12, (free.get(pg) || 0) / perPage.get(pg)));
    }

    header();
    let psalmPage = null;
    const spacesOut = {};
    const boxes = [];   // Lage jedes Elements im Heft (pt, von oben) — fürs Studio
    const box = (key, top, bottom) => { if (key) boxes.push({ key, page, x: L, w: R - L, top, bottom }); };
    const PAGE_TOP = L + 10;
    seq.forEach((b, i) => {
        if (b.kind === 'break') { if (y > PAGE_TOP + 30) newPage(b.section); return; }
        if (b.kind === 'space') {
            const eff = y > PAGE_TOP + 30 ? (b.eff ?? b.h) : 0;
            spacesOut[b.key] = Math.round(eff);   // tatsächlich gedruckter Abstand (Studio rechnet beim Ziehen davon aus)
            y = Math.max(PAGE_TOP, y + eff);
            return;
        }
        if (b.kind === 'section') {
            // Balken nicht allein unten auf der Seite: mit dem ersten Eintrag zusammen
            const next = seq[i + 1];
            const need = 25 * s + (next && next.render ? next.render(0, false) : 0);
            if (y + need > BOTTOM) newPage(null);
            box(b.key, y - 14 * s, y + 3);
            drawSection(b.title);
            lastKind = 'section';
            return;
        }
        if (b.kind === 'rule') {
            if (y + 10 > BOTTOM || lastKind !== 'item') return;
            lastKind = 'rule';
            pdf.setDrawColor(...BAR); pdf.setLineWidth(0.7);
            pdf.line(L, y - 6 * s, R, y - 6 * s);
            markLeft(y - 6 * s);
            y += 12 * s + (b.extra || 0);
            return;
        }
        const h = b.render(0, false);
        if (y + h > BOTTOM) newPage(b.section);
        drawKey = b.key; b.render(y, true); drawKey = null; lastKind = 'item';
        box(b.key, y - 14 * s, y + Math.max(h, 4) - 6 * s);
        if (b.psalm) psalmPage = page;
        y += h + GAP;
    });

    // Copyright: Box links unten auf der letzten Seite; ist dort kein Platz, wie im Bulletin unter dem Inhalt
    if (acks.size || usedIcel) {
        const ol = configService.get('onelicense_number', ''), cc = configService.get('ccli_number', '');
        const groups = [['onelicense', `Reprinted under ONE LICENSE #${ol}. All rights reserved.`], ['ccli', `CCLI License #${cc}`], ['other', 'Used with permission']];
        const rows = [];
        if (usedIcel) rows.push({ text: data.kind === 'wedding' ? ICEL_ACK_OCM : ICEL_ACK }, { gap: true });
        for (const [src, head] of groups) {
            const items = [...acks].filter(([, a]) => a.source === src);
            if (!items.length) continue;
            rows.push({ bold: true, text: head });
            for (const [name, a] of items) rows.push({ text: `${name} - ${a.line}` });
            rows.push({ gap: true });
        }
        // Box in der linken Spalte unten auf der letzten Seite (spart Platz), wenn sie dort frei ist
        const BX = L, BW = COL_X - L - 16, PAD = 7, bsz = 6.6;
        const boxLines = rows.map(r => r.gap ? null : wrap(r.text, BW - 2 * PAD, r.bold ? 'bold' : 'normal', bsz));
        const boxH = boxLines.reduce((h, ls, i) => h + (ls ? ls.length * bsz * 1.32 : 3) , 0) - 3 + 2 * PAD;
        const boxTop = BOTTOM - boxH;
        if (boxTop > (leftUsed.get(page) || 0) + 14) {
            pdf.setFillColor(245, 246, 250); pdf.setDrawColor(...BAR); pdf.setLineWidth(0.7);
            pdf.rect(BX, boxTop, BW, boxH, 'FD');
            let by = boxTop + PAD + bsz;
            rows.forEach((r, i) => {
                if (r.gap) { by += 3; return; }
                font(r.bold ? 'bold' : 'normal', bsz, BLUE);
                pdf.text(boxLines[i], BX + PAD, by);
                by += boxLines[i].length * bsz * 1.32;
            });
            rows.length = 0;
        }
        const sz = 8;
        const measure = () => rows.reduce((h, r) => h + (r.gap ? 5 : wrap(r.text, COL_W, r.bold ? 'bold' : 'normal', sz).length * sz * 1.35), 0);
        const need = measure() + 26;
        if (rows.length && y + need > BOTTOM) newPage(null);
        if (rows.length) {   // linke Spalte voll: wie im Bulletin unter dem Inhalt
            y += 4;
            pdf.setDrawColor(...BAR); pdf.setLineWidth(0.7); pdf.line(L, y, R, y);
            y += 20;
            for (const r of rows) {
                if (r.gap) { y += 5; continue; }
                const lines = wrap(r.text, COL_W, r.bold ? 'bold' : 'normal', sz);
                font(r.bold ? 'bold' : 'normal', sz, BLUE);
                pdf.text(lines, COL_X, y);
                y += lines.length * sz * 1.35;
            }
        }
    }
    pageNo();
    return { pdf, pages: page, placements, psalmPage, boxes, vboxes, spaces: spacesOut, elements: elementsOut, scale: s };
}

/** Gewählte Werke des Fensters in der Reihenfolge der Feier: [{ id, label, title, work }] (fürs Ausschnitt-Werkzeug). */
export async function worshipAidPieces(ctx) {
    const data = collect(ctx);
    const works = await dataService.load('Works');
    const byId = new Map((works || []).map(w => [String(w.id ?? w.WorksID ?? f(w).id), w]));
    const ORDER = ['Processional', 'ProcessionBride', 'HymnOpen', 'Gloria', 'Psalm', 'Alleluia', 'HymnOffertory', 'Holy', 'MysteryOfFaith', 'Amen', 'Agnus', 'HymnCommunion', 'SongOfFarewell', 'PresentationFlowers', 'HymnClose', 'Recessional'];
    const keys = [...ORDER.filter(k => k in data.val), ...Object.keys(data.val).filter(k => !ORDER.includes(k))];
    const out = [], seen = new Set();
    for (const k of keys) {
        const v = data.val[k];
        if (!v || isSentinelValue(v) || Number(v) < 0 || seen.has(String(v))) continue;
        const w = byId.get(String(v));
        if (!w) continue;
        seen.add(String(v));
        // Alleluia-Vers: die Noten (und damit der Ausschnitt) gehören zum Refrain
        const rf = f(w).AlleluiaRefrain ? byId.get(String(f(w).AlleluiaRefrain)) : null;
        if (rf) { out.push({ id: String(f(w).AlleluiaRefrain), label: data.label[k] || k, title: `${String(f(rf).Title || '')} (refrain of ${String(f(w).Title || '')})`, work: rf }); continue; }
        out.push({ id: String(v), label: data.label[k] || k, title: String(f(w).Title || ''), work: w });
    }
    return out;
}

// ============================================================
// KNOPF
// ============================================================

/** Knopf „Worship Aid" im Funeral-Fenster: Werte des Fensters → PDF herunterladen. */
/** Druckauflage: höchste Zahl aus „Expected attendance" (z. B. „25-35") + 15; 0 = nichts eingetragen. */
export function worshipAidCopies(attendance) {
    const nums = String(attendance || '').match(/\d+/g);
    return nums ? Math.max(...nums.map(Number)) + 15 : 0;
}

/** Knopf „Worship Aid": öffnet das Worship Aid Studio (Vorschau + Einstellungen je Feier, 20.11.2026). */
export async function openFuneralWorshipAid(ctx, btn = null) {
    if (btn) btn.disabled = true;
    try {
        const { openWorshipAidStudio } = await import('/modale/WorshipAidStudio.js');
        await openWorshipAidStudio(ctx);
    } catch (err) {
        logger.error('[FuneralWorshipAid] studio failed', err);
        notify.error('Could not open the worship aid studio');
    } finally {
        if (btn) btn.disabled = false;
    }
}

/** Heft direkt herunterladen (ohne Studio), mit den gespeicherten Einstellungen der Feier. */
export async function downloadFuneralWorshipAid(ctx, btn = null) {
    const data = collect(ctx);
    if (btn) btn.disabled = true;
    try {
        const { blob, fileName, pages } = await generateFuneralWorshipAid(data, { name: data.name, readings: data.readings, placeholders: true, layout: data.layout });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob); a.download = fileName;
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 4000);
        if (pages > worshipAidMaxPages(data.kind)) notify.warning(`The worship aid has ${pages} pages — more than ${worshipAidMaxPages(data.kind)}.`);
        else {
            const copies = worshipAidCopies(data.attendance);
            notify.success(`Worship aid ready (${pages} page${pages === 1 ? '' : 's'})`
                + (copies ? ` — print ${copies} copies (expected ${data.attendance} + 15)` : ' — no expected attendance entered')
                + (data.name ? '' : ' — no name of the deceased entered'));
        }
    } catch (err) {
        logger.error('[FuneralWorshipAid] failed', err);
        notify.error('Could not create the worship aid');
    } finally {
        if (btn) btn.disabled = false;
    }
}
