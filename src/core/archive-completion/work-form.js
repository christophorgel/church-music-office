/**
 * /src/core/archive-completion/work-form.js
 * Werk-Formular, das sich nach der KATEGORIE richtet (rules.js): welche Felder die Kategorie
 * zeigt, welche Pflicht sind (mit *), welche noch fehlen (rot) — und beim Kategorie-Wechsel
 * schaltet das Formular sofort um. Eigenstaendige Komponente: Bulk-Import (ArchiveImporter,
 * Review-Schritt) und spaeter der Einzel-Upload bauen daraus.
 *
 * Schreibt NICHTS in die Datenbank — ausser wenn der Nutzer ausdruecklich „➕ New composer…"
 * bzw. „➕ New tune…" waehlt (composer-tools.js, db-proxy). KI-Werte sind nur Vorbefuellung
 * (work._suggested markiert sie hellblau, bis sie geaendert werden).
 *
 * Feld-Logik (wie frueher die Karte in Complete, heute gleich im Werk-Dialog):
 *   - Basis-Felder Language, Voicing, Key, Difficulty, Duration, Rehearsals: sichtbar, solange die
 *     Kategorie sie nicht ausblendet (HIDDEN_BY_CATEGORY).
 *   - Instruments / Alleluia Refrain: nur wo die Kategorie-Regel sie nennt (showsField).
 *   - Tune: wo die Regel es nennt, bei HymnTune, oder wenn schon ein Wert/KI-Name da ist („none" erlaubt).
 *   - Hymnal + Nummer (HymnalsID, „Hymnal Number"): nur bei HymnTune (Nutzer 08.10.2026 — statt
 *     Voicing/Difficulty/Duration/Rehearsals, die die Regel dort ausblendet). HymnTune ist KOMPAKT:
 *     ohne Opus und ohne die Häkchen-Zeile, alle Felder paarweise nebeneinander (L.compact).
 *   - Sammelband (isCollection): nur Titel, Kategorie, Komponist(en), Opus, Verlag, die an die
 *     Stuecke vererbten Felder (Language, Voicing) und band-weite Felder (Instruments);
 *     Pflicht auf der Karte nur Titel + Komponist (ALBUM_CARD_REQUIRED). Der Rest steht je Stueck.
 *
 * API:
 *   const form = createWorkForm({
 *       mount,                     // Element (Pflicht)
 *       work: {},                  // Entwurf mit DB-Feldnamen; Hinweise: composerName, tuneName (KI-Namen
 *                                  // ohne Treffer → werden beim Import angelegt), _suggested: ['Title', …]
 *       categories, composers, tunes, languages, works, hymnals,   // Arrays oder () => Array
 *       dataService,               // fuer ➕ New composer / New tune (setLocalData)
 *       isCollection: false,
 *       showToggles: true,         // ⭐ Favorite / 👎 Bad / digital only / in archive / One & Done
 *       occasions: null,           // { catalog:[{key,label,group}], cache?:{suggestions,origin,lyrics},
 *                                  //   enabledFor?(categoryId, categories) → bool, onLoaded?(cache),
 *                                  //   ai?: false → keine KI-Vorschlaege, nur ✏️ Edit Sundays }
 *       onChange(fields, { missing }),
 *       onCategoryChange(newId, prevId),
 *   });
 *   form.getFields()        → { Title, CategoryID, ComposerID, AdditionalComposers[], Opus, Publisher, … }
 *                              (nur sichtbare Felder; Duration in ms; IDs als Zahl)
 *   form.getHints()         → { composerName, tuneName }   (nur wenn KI-Name statt ID gewaehlt)
 *   form.getImportPayload() → { fields, composerName?, tuneName? }  (Format fuer archive-import.php)
 *   form.getOccasions()     → [{ occasion_key, cycle, confidence, reason }]  (angehakte Sonntage)
 *   o.fileType              → { options(): [{id,label}], get(), set(id), note()?, hidden()? } — Feld „File type" neben Publisher
 *   form.validate({ mark = true }) → { ok, missing: ['Title', …], labels: ['Title', …] }
 *   form.setCategory(id), form.setValues(partial), form.setCollection(bool), form.refreshOccasions()
 *   form.element, form.destroy()
 */

import { escapeHtml } from '../utils.js';
import { categoryOptionsHtml, categoryId, isContainerOnly, KEY_OPTIONS, formatDurationForDisplay, formatDurationForNinox } from '../archive-helpers.js';
import * as rules from './rules.js';
import {
    composerOptions, languageOptions, tuneOptions, refrainOptions, difficultyOptions,
    VOICING_SUGGESTIONS, INSTRUMENT_SUGGESTIONS,
} from './options.js';
import { coComposerRowHtml, bindCoComposerRow, promptAddComposer, promptAddTune, additionalComposerIds } from './composer-tools.js';
import { suggestAdhoc, toOccasionChoice } from './occasion-panel.js';
import { showOccasionEditor } from '../../components/OccasionEditorModal.js';
import { mountYtRecordings } from './yt-recordings.js';
import { ensureCompletionCss } from './styles.js';
import { normalizeOpus, splitOpusFromTitle, mergeOpus } from '../opus.js';
import { mountLicenseBuilder } from '../license-builder.js';

export const FIELD_LABELS = {
    Title: 'Title', CategoryID: 'Category', ComposerID: 'Composer', Opus: 'Opus', Publisher: 'Publisher',
    LanguageID: 'Language', Voicing: 'Voicing', Key: 'Key', Difficulty: 'Difficulty', Duration: 'Duration (m:ss)',
    RehearsalsNeeded: 'Rehearsals needed', Instruments: 'Instruments', TunesID: 'Tune', AlleluiaRefrain: 'Alleluia Refrain',
    HymnalsID: 'Hymnal', HymnalNumber: 'Hymnal no.',
};

/** Felder, die die Kategorie ausblenden kann (Basis-Satz der Karte). */
const BASE_RULE_FIELDS = ['LanguageID', 'Voicing', 'Key', 'Difficulty', 'Duration', 'RehearsalsNeeded'];
const TOGGLES = ['Preferred', 'Disliked', 'DigitalOnly', 'Archived', 'OneAndDone'];
const AI = '__ai__';
const NEW = '__new__';

let formSeq = 0;

function ensureWorkFormCss() {
    ensureCompletionCss();
    if (typeof document === 'undefined' || document.getElementById('archive-work-form-css')) return;
    const v = document.querySelector('meta[name="app-version"]')?.content || Date.now();
    const link = document.createElement('link');
    link.id = 'archive-work-form-css';
    link.rel = 'stylesheet';
    link.href = `/src/core/archive-completion/work-form.css?v=${v}`;
    document.head.appendChild(link);
}

const listOf = (v) => (typeof v === 'function' ? (v() || []) : (v || []));

// ---- Alleluia-Refrain: Notenbild je Refrain zum Aussuchen (02.10.2026) ----------
let refrainFilesPromise = null;   // WorksID → Drive-ID der Vorschau-PDF (Melody bevorzugt), einmal je Seite
function refrainPreviewFiles(ds) {
    if (!refrainFilesPromise && ds?.load) {
        refrainFilesPromise = ds.load('Files').then(rows => {
            const map = new Map();
            for (const r of rows || []) {
                const f = r.fields || r;
                const wid = String(f.WorksID ?? '');
                const name = String(f.FileName || f.FilePath || '');
                if (!wid || !f.drive_file_id || !/\.pdf$/i.test(name)) continue;
                const prev = map.get(wid);
                if (!prev || (!/^melody/i.test(prev.name) && /^melody/i.test(name))) map.set(wid, { drive: f.drive_file_id, name });
            }
            return map;
        }).catch(() => { refrainFilesPromise = null; return new Map(); });
    }
    return refrainFilesPromise || Promise.resolve(new Map());
}
const refrainThumbUrl = (drive, page = 1) => `/api/score-thumb.php?drive=${encodeURIComponent(drive)}${page > 1 ? `&page=${page}` : ''}`;
const str = (v) => (v === null || v === undefined ? '' : String(v));
const intOrNull = (v) => { const n = parseInt(v, 10); return Number.isNaN(n) ? null : n; };

/** Standard: Sonntags-Vorschlaege fuer Chor und HymnTune (wie der bisherige Import). */
function defaultOccasionCategory(id, categories) {
    const c = (categories || []).find(x => String(categoryId(x)) === String(id));
    const name = (c?.Category || '').trim().toLowerCase();
    return name === 'choir' || name === 'hymntune';
}

export function createWorkForm(o = {}) {
    if (!o.mount) throw new Error('createWorkForm: mount required');
    ensureWorkFormCss();
    const uid = `wf${++formSeq}`;
    const cats = () => listOf(o.categories);
    const composers = () => listOf(o.composers);
    const tunes = () => listOf(o.tunes);
    const languages = () => listOf(o.languages);
    const hymnals = () => listOf(o.hymnals);
    const works = () => listOf(o.works);
    const showToggles = o.showToggles !== false;
    let isCollection = !!o.isCollection;
    let destroyed = false;

    const w = o.work || {};
    const suggested = new Set(Array.isArray(w._suggested) ? w._suggested : []);
    const values = {
        Title: str(w.Title), CategoryID: str(w.CategoryID), Opus: str(w.Opus), Publisher: str(w.Publisher),
        LanguageID: str(w.LanguageID), Voicing: str(w.Voicing), Key: str(w.Key), Difficulty: str(w.Difficulty),
        Duration: formatDurationForDisplay(w.Duration), RehearsalsNeeded: str(w.RehearsalsNeeded),
        Instruments: str(w.Instruments), AlleluiaRefrain: str(w.AlleluiaRefrain) === '0' ? '' : str(w.AlleluiaRefrain),
        ComposerID: w.ComposerID ? String(w.ComposerID) : (w.composerName ? AI : ''),
        TunesID: w.TunesID ? String(w.TunesID) : (w.tuneName ? AI : ''),
        HymnalsID: str(w.HymnalsID), HymnalNumber: str(w.HymnalNumber ?? w['Hymnal Number']),
        AdditionalComposers: additionalComposerIds(w),
        // Lizenz statt des früheren Häkchens „Report to OneLicense" (src/core/license-info.js)
        LicenseSource: str(w.LicenseSource || (Number(w.ReportOneLicense) === 1 ? 'onelicense' : '')),
        CopyrightText: str(w.CopyrightText),
    };
    for (const t of TOGGLES) values[t] = Number(w[t]) === 1 || w[t] === true;
    // Opus nie im Titel, immer im Standard (src/core/opus.js) — auch bei Vorbelegung aus KI/Cache.
    {
        const sp = splitOpusFromTitle(values.Title);
        if (sp.opus) { values.Title = sp.title; values.Opus = mergeOpus(values.Opus, sp.opus); }
        values.Opus = normalizeOpus(values.Opus);
    }
    // Ueberrubriken (Organ, Liturgy) nie vorbelegen: in ihnen kann kein Werk liegen, und ein
    // vorbelegter Wert bliebe im Select waehlbar (categoryOptionsHtml sperrt nur NICHT gewaehlte).
    // Kam z. B. aus alten Voranalysen (scores/_preanalysis, vor der Organ-Aufteilung).
    const isContainerId = (id) => !!id && isContainerOnly(cats().find(c => String(categoryId(c)) === String(id)));
    if (isContainerId(values.CategoryID)) { values.CategoryID = ''; suggested.delete('CategoryID'); }
    let composerName = str(w.composerName).trim();
    let tuneName = str(w.tuneName).trim();

    const root = document.createElement('div');
    root.className = 'wf';
    o.mount.appendChild(root);

    // ---- Regeln ---------------------------------------------------------------
    const ctx = () => ({ categories: cats(), isCollection });
    const probeBase = () => ({ CategoryID: values.CategoryID || null, IsCollection: isCollection ? 1 : 0 });

    function layout() {
        const probe = probeBase();
        const c = ctx();
        const hidden = new Set(rules.hiddenFields(probe, c));
        const albumWide = rules.albumWideFields(probe, c);
        const required = new Set(rules.cardRequiredFields(probe, c));
        const shows = (f) => rules.showsField(probe, f, c);
        const catName = (cats().find(x => String(categoryId(x)) === String(values.CategoryID))?.Category || '').trim().toLowerCase();
        const visible = new Set();
        if (isCollection) {
            for (const f of rules.INHERIT_FROM_PARENT) if (!hidden.has(f)) visible.add(f);
            for (const f of albumWide) visible.add(f);
        } else {
            for (const f of BASE_RULE_FIELDS) if (!hidden.has(f)) visible.add(f);
            if (shows('Instruments')) visible.add('Instruments');
            if (shows('AlleluiaRefrain')) visible.add('AlleluiaRefrain');
            if (shows('TunesID') || catName === 'hymntune' || values.TunesID) visible.add('TunesID');
            if (catName === 'hymntune' || values.HymnalsID) visible.add('HymnalsID');   // Gesangbuch + Nummer
        }
        // Orgelwerke (Organ und Unterrubriken wie Literature) werden nie gemeldet: keine Lizenz-Abfrage
        // (der Server schlaegt dafuer auch keine vor, aiLicenseSuggestion) — Nutzerwunsch 09.10.2026
        const noLicense = rules.categoryRuleKeys({ CategoryID: values.CategoryID }, ctx()).some(k => k === 'organ' || k.startsWith('organ ') || k.startsWith('organ('));
        return { hidden, visible, required, albumWide, composerHidden: hidden.has('ComposerID'), oneAndDoneHidden: hidden.has('OneAndDone'),
            noLicense, compact: !isCollection && catName === 'hymntune' };   // Gemeindelied: kurzes Formular, zwei Felder je Zeile
    }

    /** Werte in Regel-Form (fuer missingRequired): KI-Namen zaehlen als gefuellt (sie werden beim Import angelegt). */
    function probeFull() {
        const f = getFields();
        if (values.ComposerID === AI && composerName) f.ComposerID = AI;
        if (values.TunesID === AI && tuneName) f.TunesID = AI;
        return { ...probeBase(), ...f };
    }

    function missingList() {
        const miss = rules.missingRequired(probeFull(), ctx());
        if (!values.CategoryID) miss.unshift('CategoryID');
        if (!values.Title.trim() && !miss.includes('Title')) miss.unshift('Title');
        return miss;
    }

    // ---- Rendern ----------------------------------------------------------------
    const idOf = (key) => `${uid}_${key}`;

    function fieldHtml(key, control, L, { wide = false, label = FIELD_LABELS[key] || key, hint = '' } = {}) {
        const req = key === 'Title' || key === 'CategoryID' || L.required.has(key);
        return `
            <div class="wf-field field-group${wide ? ' wf-wide' : ''}${req ? ' is-required' : ''}" data-wf-field="${escapeHtml(key)}">
                <label for="${idOf(key)}">${escapeHtml(label)}${req ? ' <span class="wf-req" aria-hidden="true">*</span>' : ''}${hint ? ` <span class="wf-hint">${escapeHtml(hint)}</span>` : ''}</label>
                ${control}
            </div>`;
    }

    const sugg = (key) => (suggested.has(key) ? ' is-suggested' : '');
    const input = (key, { type = 'text', list = '', placeholder = '', extra = '' } = {}) =>
        `<input id="${idOf(key)}" class="field-input wf-input${sugg(key)}" type="${type}" data-wf="${key}" value="${escapeHtml(values[key])}"${list ? ` list="${uid}_${list}"` : ''}${placeholder ? ` placeholder="${escapeHtml(placeholder)}"` : ''}${extra}>`;
    const select = (key, opts, { first = '– none –', pre = '' } = {}) =>
        `<select id="${idOf(key)}" class="field-select wf-input${sugg(key)}" data-wf="${key}">
            <option value="">${escapeHtml(first)}</option>${pre}
            ${opts.map(op => `<option value="${escapeHtml(String(op.value))}"${String(op.value) === String(values[key]) ? ' selected' : ''}>${escapeHtml(op.label)}</option>`).join('')}
        </select>`;

    function composerControl() {
        const aiOpt = composerName
            ? `<option value="${AI}"${values.ComposerID === AI ? ' selected' : ''}>➕ Create on import: ${escapeHtml(composerName)}</option>` : '';
        return select('ComposerID', composerOptions(composers()), { pre: `${aiOpt}<option value="${NEW}">➕ New composer…</option>` });
    }
    function tuneControl() {
        const aiOpt = tuneName
            ? `<option value="${AI}"${values.TunesID === AI ? ' selected' : ''}>➕ Create on import: ${escapeHtml(tuneName)}</option>` : '';
        return select('TunesID', tuneOptions(tunes()), { pre: `${aiOpt}<option value="${NEW}">➕ New tune…</option>` });
    }

    let licBuilder = null;   // Lizenz-Baustein (src/core/license-builder.js) — hört auf das Publisher-Feld
    function render() {
        if (destroyed) return;
        const L = layout();
        const v = L.visible;
        const catLabel = isCollection ? 'For the whole collection — pieces inherit it when empty' : '';
        const parts = [];
        const wide = !L.compact;   // HymnTune: Titel, Komponist und Tune nur halbbreit (zwei je Zeile)
        const tuneField = () => fieldHtml('TunesID', tuneControl(), L, { wide, label: 'Tune (hymn melody)', hint: v.has('HymnalsID') ? 'none is fine — not every tune has a name' : '' });
        parts.push(fieldHtml('Title', input('Title', { extra: ' autocomplete="off"' }), L, { wide, label: isCollection ? 'Collection title' : 'Title' }));
        parts.push(fieldHtml('CategoryID', `<select id="${idOf('CategoryID')}" class="field-select wf-input${sugg('CategoryID')}" data-wf="CategoryID">
                <option value="">— pick a category —</option>${categoryOptionsHtml(cats(), values.CategoryID, { assignable: true })}</select>`, L));
        if (!L.compact) parts.push(fieldHtml('Opus', input('Opus', { placeholder: 'e.g. Op. 65 No. 2, BWV 565' }), L));
        if (!L.composerHidden) {
            const coRow = coComposerRowHtml({ ComposerID: values.ComposerID, AdditionalComposers: values.AdditionalComposers },
                { composers: composers(), id: `${uid}_cocomp`, selectId: `${uid}_cocomp_add` });
            parts.push(fieldHtml('ComposerID', composerControl() + coRow, L, { wide }));
        }
        if (L.compact && v.has('TunesID')) parts.push(tuneField());   // neben dem Komponisten
        if (v.has('LanguageID')) parts.push(fieldHtml('LanguageID', select('LanguageID', languageOptions(languages())), L, { hint: catLabel ? 'all pieces' : '' }));
        if (v.has('Voicing')) parts.push(fieldHtml('Voicing', input('Voicing', { list: 'voicings', placeholder: 'e.g. SATB' }), L, { hint: catLabel ? 'all pieces' : '' }));
        if (v.has('Key')) parts.push(fieldHtml('Key', select('Key', KEY_OPTIONS), L));
        if (v.has('Difficulty')) parts.push(fieldHtml('Difficulty', select('Difficulty', difficultyOptions()), L));
        if (v.has('Duration')) parts.push(fieldHtml('Duration', input('Duration', { placeholder: '4:30', extra: ' inputmode="numeric"' }), L));
        if (v.has('RehearsalsNeeded')) parts.push(fieldHtml('RehearsalsNeeded', input('RehearsalsNeeded', { type: 'number', extra: ' min="0"' }), L));
        if (v.has('Instruments')) parts.push(fieldHtml('Instruments', input('Instruments', { list: 'instruments', placeholder: 'e.g. Trumpet' }), L,
            { wide: true, hint: L.albumWide.includes('Instruments') && isCollection ? 'written into every piece' : '' }));
        if (!L.compact && v.has('TunesID')) parts.push(tuneField());
        if (v.has('HymnalsID')) {
            const hOpts = hymnals().map(h => ({ value: h.HymnalsID ?? h.id ?? h.fields?.HymnalsID, label: String(h.Name ?? h.fields?.Name ?? '').trim() }))
                .filter(x => x.value && x.label).sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base' }));
            parts.push(fieldHtml('HymnalsID', select('HymnalsID', hOpts), L));
            parts.push(fieldHtml('HymnalNumber', input('HymnalNumber', { placeholder: 'e.g. 432', extra: ' inputmode="numeric"' }), L));
        }
        if (v.has('AlleluiaRefrain')) parts.push(fieldHtml('AlleluiaRefrain', select('AlleluiaRefrain', refrainOptions(cats(), works())), L, { wide: true }));
        parts.push(fieldHtml('Publisher', input('Publisher', { placeholder: 'e.g. GIA' }), L));
        // Dateityp der hochgeladenen Datei (Import-Review): Werte und Logik liefert der Aufrufer (o.fileType)
        if (o.fileType && !o.fileType.hidden?.()) {
            const cur = String(o.fileType.get() ?? '');
            parts.push(fieldHtml('FileType', `<select id="${idOf('FileType')}" class="field-select wf-input" data-wf-ft>
                ${(o.fileType.options?.() || []).map(ft => `<option value="${escapeHtml(String(ft.id))}"${String(ft.id) === cur ? ' selected' : ''}>${escapeHtml(ft.label)}</option>`).join('')}
            </select>`, L, { label: 'File type', hint: o.fileType.note?.() || '' }));
        }

        const toggles = showToggles ? `
            ${L.compact ? '' : `<div class="wf-toggles wf-wide">
                <label class="checkbox-inline wf-toggle wf-fav"><input type="checkbox" data-wf="Preferred"${values.Preferred ? ' checked' : ''}> ⭐ Favorite</label>
                <label class="checkbox-inline wf-toggle wf-bad"><input type="checkbox" data-wf="Disliked"${values.Disliked ? ' checked' : ''}> 👎 Bad</label>
                <label class="checkbox-inline wf-toggle"><input type="checkbox" data-wf="DigitalOnly"${values.DigitalOnly ? ' checked' : ''}> Digital only</label>
                <label class="checkbox-inline wf-toggle"><input type="checkbox" data-wf="Archived"${values.Archived ? ' checked' : ''}> In archive</label>
                ${L.oneAndDoneHidden || isCollection ? '' : `<label class="checkbox-inline wf-toggle"><input type="checkbox" data-wf="OneAndDone"${values.OneAndDone ? ' checked' : ''}> 🎯 One &amp; Done choir</label>`}
            </div>`}
            ${L.noLicense ? '' : `<div class="wf-field field-group wf-wide" data-wf-field="LicenseSource">
                <label>License &amp; copyright <span class="wf-hint">bulletin + license report — the line follows the required form, rights holder = Publisher</span></label>
                <div data-wf-lic></div>
            </div>`}
` : '';

        const occOn = occasionsEnabled();
        root.innerHTML = `
            <div class="wf-grid">${parts.join('')}${toggles}</div>
            <div class="wf-missing" data-wf-missing hidden></div>
            ${occOn ? '<div class="wf-occ cmp-occ" data-wf-occ></div>' : ''}
            ${o.recordings && !o.recordings.mount && !isCollection ? '<div class="wf-yt" data-wf-yt></div>' : ''}
            <datalist id="${uid}_voicings">${VOICING_SUGGESTIONS.map(x => `<option value="${escapeHtml(x)}"></option>`).join('')}</datalist>
            <datalist id="${uid}_instruments">${INSTRUMENT_SUGGESTIONS.map(x => `<option value="${escapeHtml(x)}"></option>`).join('')}</datalist>`;

        // Lizenz + Copyright-Zeile nach Vorschrift (src/core/license-builder.js)
        const licMount = root.querySelector('[data-wf-lic]');
        licBuilder = null;
        if (licMount) {
            const comp = composers().find(c => String(c.ComposerID ?? c.id) === String(values.ComposerID));
            licBuilder = mountLicenseBuilder({
                mount: licMount, source: values.LicenseSource, credit: values.CopyrightText, publisher: values.Publisher,
                title: values.Title, composerName: comp ? [comp.FirstName, comp.LastName].filter(Boolean).join(' ') : composerName,
                suggested: suggested.has('LicenseSource') || suggested.has('CopyrightText'),
                onChange: (f) => {
                    values.LicenseSource = f.LicenseSource || '';
                    values.CopyrightText = f.CopyrightText || '';
                    // Rechteinhaber vom Blatt füllt ein leeres Publisher-Feld vor; der Verlag aus dem
                    // eingefügten ©-Vermerk (fromNotice) ersetzt auch ein gefülltes
                    if (f.Publisher && (f.fromNotice || !String(values.Publisher || '').trim())) {
                        values.Publisher = f.Publisher;
                        const pub = root.querySelector('[data-wf="Publisher"]');
                        if (pub) pub.value = f.Publisher;
                    }
                    suggested.delete('LicenseSource'); suggested.delete('CopyrightText');
                    emitChange();
                },
            });
        }
        bindCoComposerRow(root.querySelector(`#${uid}_cocomp`), {
            onRemove: (id) => { values.AdditionalComposers = values.AdditionalComposers.filter(x => String(x) !== String(id)); rerender(); },
            onAdd: (id) => { if (!values.AdditionalComposers.includes(String(id))) values.AdditionalComposers.push(String(id)); rerender(); },
            onNew: async () => {
                const res = await promptAddComposer({ composers: listOf(o.composers), dataService: o.dataService, slot: 'additional' });
                if (res?.id && !values.AdditionalComposers.includes(String(res.id))) values.AdditionalComposers.push(String(res.id));
                rerender();
            },
        });
        root.querySelector('[data-wf-ft]')?.addEventListener('change', (e) => {
            o.fileType?.set(parseInt(e.target.value, 10) || null);
            const hint = root.querySelector('[data-wf-field="FileType"] .wf-hint');
            if (hint) hint.textContent = o.fileType?.note?.() || '';
        });
        if (occOn) renderOccasions();
        if (o.recordings && !o.recordings.mount && !isCollection) renderRecordings();
        else if (o.recordings?.mount) syncExternalRecordings();
        mountRefrainPicker();
        updateMarks(false);
    }

    /**
     * „Alleluia Refrain“ als eigene Aufklappliste (02.10.2026, Nutzerwunsch): Liste offen, Maus über
     * einem Eintrag → dessen Noten erscheinen direkt neben dem Fenster; weiter zum nächsten → das
     * nächste. Klick (oder Enter) wählt. Das echte <select> bleibt versteckt die Quelle für das Formular.
     */
    function mountRefrainPicker() {
        const field = root.querySelector('[data-wf-field="AlleluiaRefrain"]');
        const sel = field?.querySelector('select[data-wf="AlleluiaRefrain"]');
        if (!sel) return;
        const opts = refrainOptions(cats(), works());
        if (!opts.length) return;
        sel.style.display = 'none';
        const wrap = document.createElement('div');
        wrap.className = 'wf-rp';
        const btnLabel = () => opts.find(op => String(op.value) === String(sel.value))?.label || '– none –';
        wrap.innerHTML = `<button type="button" class="field-select wf-rp-btn${sel.classList.contains('is-suggested') ? ' is-suggested' : ''}" aria-haspopup="listbox"><span class="wf-rp-cur"></span></button>
            <div class="wf-rp-list" role="listbox" hidden>
                <div class="wf-rp-opt" role="option" data-v="">– none –</div>
                ${opts.map(op => `<div class="wf-rp-opt" role="option" data-v="${escapeHtml(String(op.value))}">${escapeHtml(op.label)}</div>`).join('')}
            </div>`;
        sel.after(wrap);
        const btn = wrap.querySelector('.wf-rp-btn');
        const list = wrap.querySelector('.wf-rp-list');
        const cur = wrap.querySelector('.wf-rp-cur');
        cur.textContent = btnLabel();

        // Vorschau neben dem Fenster (fixed, außerhalb des Fensters)
        const prev = document.createElement('div');
        prev.className = 'wf-rp-preview';
        prev.hidden = true;
        document.body.appendChild(prev);
        const imgCache = new Map();
        let files = null;
        refrainPreviewFiles(o.dataService).then(m => { files = m; });
        // Vorschau direkt neben der offenen Liste (wie im Alleluia-Verse-Fenster), nie darüber.
        // UI-Zoom (html { zoom: 0.85 }): Rechtecke sind sichtbare Pixel, style.left gilt in Layout-Pixeln.
        const placePreview = () => {
            const zoom = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
            const lr = (list.hidden ? btn : list).getBoundingClientRect();
            const L = { left: lr.left / zoom, right: lr.right / zoom, top: lr.top / zoom };
            const vw = window.innerWidth / zoom, vh = window.innerHeight / zoom, gap = 10;
            const right = vw - L.right - gap - 12, leftSpace = L.left - gap - 12;
            let w, left;
            if (right >= 300 || right >= leftSpace) { w = Math.min(600, right); left = L.right + gap; }
            else { w = Math.min(600, leftSpace); left = L.left - gap - w; }
            const top = Math.max(12, Math.min(L.top, vh - 260));
            Object.assign(prev.style, { left: `${left}px`, top: `${top}px`, width: `${Math.max(180, w)}px`, maxHeight: `${vh - top - 12}px` });
        };
        let showFor = null, timer = null;
        const show = (v) => {
            if (!v) { prev.hidden = true; showFor = null; return; }
            if (showFor === v) return;
            showFor = v;
            clearTimeout(timer);
            timer = setTimeout(() => {
                const label = opts.find(op => String(op.value) === v)?.label || '';
                const wk = works().find(x => String(x.id ?? x.WorksID) === v) || {};
                const f = files?.get(v) || (wk.ParentWorkID ? files?.get(String(wk.ParentWorkID)) : null);
                placePreview();
                prev.hidden = false;
                if (!f) { prev.innerHTML = `<div class="wf-rp-pt">${escapeHtml(label)}</div><div class="wf-rp-wait">${files ? 'No score file' : 'Loading…'}</div>`; return; }
                const page = Math.max(1, parseInt(wk.PageStart, 10) || 1);
                let im = imgCache.get(v);
                if (!im) { im = new Image(); im.alt = ''; im.src = refrainThumbUrl(f.drive, page); imgCache.set(v, im); }
                prev.innerHTML = `<div class="wf-rp-pt">${escapeHtml(label)}</div>`;
                if (!im.complete) {
                    const wait = document.createElement('div'); wait.className = 'wf-rp-wait'; wait.textContent = 'Loading preview…';
                    prev.appendChild(wait);
                    im.addEventListener('load', () => { if (showFor === v) wait.remove(); }, { once: true });
                    im.addEventListener('error', () => { if (showFor === v) wait.textContent = 'No preview'; }, { once: true });
                }
                prev.appendChild(im);
            }, 60);
        };
        const items = () => [...list.querySelectorAll('.wf-rp-opt')];
        const mark = (el) => { items().forEach(x => x.classList.toggle('is-hi', x === el)); if (el) { el.scrollIntoView({ block: 'nearest' }); show(el.dataset.v); } };
        const open = () => {
            list.hidden = false;
            const on = items().find(x => x.dataset.v === String(sel.value || ''));
            items().forEach(x => x.classList.toggle('is-on', x === on));
            mark(on || null);
            document.addEventListener('mousedown', outside, true);
        };
        const closeList = () => { list.hidden = true; show(null); document.removeEventListener('mousedown', outside, true); };
        const outside = (e) => { if (!wrap.contains(e.target)) closeList(); };
        const choose = (v) => {
            sel.value = v;
            cur.textContent = btnLabel();
            btn.classList.remove('is-suggested');
            sel.dispatchEvent(new Event('change', { bubbles: true }));
            closeList();
            btn.focus();
        };
        btn.addEventListener('click', () => (list.hidden ? open() : closeList()));
        list.addEventListener('mouseover', (e) => { const el = e.target.closest('.wf-rp-opt'); if (el) mark(el); });
        list.addEventListener('click', (e) => { const el = e.target.closest('.wf-rp-opt'); if (el) choose(el.dataset.v); });
        wrap.addEventListener('keydown', (e) => {
            if (list.hidden) { if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) { e.preventDefault(); open(); } return; }
            const all = items(), i = all.findIndex(x => x.classList.contains('is-hi'));
            if (e.key === 'ArrowDown') { e.preventDefault(); mark(all[Math.min(all.length - 1, i + 1)]); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); mark(all[Math.max(0, i - 1)]); }
            else if (e.key === 'Enter') { e.preventDefault(); if (i >= 0) choose(all[i].dataset.v); }
            else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeList(); btn.focus(); }
        });
        // Aufräumen, wenn das Formular neu gezeichnet oder das Fenster geschlossen wird
        const mo = new MutationObserver(() => { if (!wrap.isConnected) { prev.remove(); document.removeEventListener('mousedown', outside, true); mo.disconnect(); } });
        mo.observe(document.body, { childList: true, subtree: true });
    }

    /** Neu zeichnen und den Fokus (falls in einem Feld) behalten. */
    function rerender() {
        const key = document.activeElement?.closest?.('.wf') === root ? document.activeElement.dataset?.wf : null;
        render();
        if (key) root.querySelector(`[data-wf="${key}"]`)?.focus();
        emitChange();
    }

    function updateMarks(showSummary) {
        const miss = missingList();
        root.querySelectorAll('[data-wf-field]').forEach(el => {
            el.classList.toggle('is-missing', miss.includes(el.dataset.wfField));
        });
        const box = root.querySelector('[data-wf-missing]');
        if (box) {
            const show = showSummary && miss.length > 0;
            box.hidden = !show;
            box.textContent = show ? `Still missing: ${miss.map(f => FIELD_LABELS[f] || f).join(', ')}` : '';
        }
        return miss;
    }

    function emitChange() {
        if (destroyed) return;
        o.onChange?.(getFields(), { missing: missingList() });
    }

    // ---- Eingaben ---------------------------------------------------------------
    const onInput = (e) => {
        const el = e.target.closest('[data-wf]');
        if (!el || !root.contains(el)) return;
        const key = el.dataset.wf;
        if (TOGGLES.includes(key)) return;                 // Checkboxen laufen ueber change
        if (el.tagName === 'SELECT') return;               // Selects laufen ueber change
        values[key] = el.value;
        if (suggested.delete(key)) el.classList.remove('is-suggested');
        if (key === 'Publisher') licBuilder?.setPublisher(el.value);   // Rechteinhaber der Copyright-Zeile
        updateMarks(false);
        emitChange();
    };

    const onChangeEvt = async (e) => {
        const el = e.target.closest('[data-wf]');
        if (!el || !root.contains(el)) return;
        const key = el.dataset.wf;
        if (suggested.delete(key)) el.classList.remove('is-suggested');
        if (TOGGLES.includes(key)) {
            values[key] = el.checked;
            // Favorit und „schlecht" schliessen sich aus (wie ★/👎 im Werk-Dialog).
            if (key === 'Preferred' && el.checked) { values.Disliked = false; const b = root.querySelector('[data-wf="Disliked"]'); if (b) b.checked = false; }
            if (key === 'Disliked' && el.checked) { values.Preferred = false; const b = root.querySelector('[data-wf="Preferred"]'); if (b) b.checked = false; }
            emitChange();
            return;
        }
        // Opus aus dem Titel ins Opus-Feld holen, Opus-Eingabe in den Standard bringen.
        if (key === 'Title') {
            const sp = splitOpusFromTitle(el.value);
            if (sp.opus) {
                el.value = sp.title;
                values.Opus = mergeOpus(values.Opus, sp.opus);
                const opusEl = root.querySelector('[data-wf="Opus"]');
                if (opusEl) opusEl.value = values.Opus;
            }
        } else if (key === 'Opus') {
            el.value = normalizeOpus(el.value);
        }
        if (el.tagName !== 'SELECT') { values[key] = el.value; updateMarks(false); emitChange(); return; }

        if (key === 'CategoryID') { setCategory(el.value); return; }
        if (key === 'ComposerID' && el.value === NEW) {
            el.value = values.ComposerID;                  // bis zur Antwort alten Wert zeigen
            const res = await promptAddComposer({ composers: listOf(o.composers), dataService: o.dataService, slot: 'main' });
            if (res?.id) values.ComposerID = String(res.id);
            rerender();
            return;
        }
        if (key === 'TunesID' && el.value === NEW) {
            el.value = values.TunesID;
            const res = await promptAddTune({ tunes: listOf(o.tunes), dataService: o.dataService });
            if (res?.id) values.TunesID = String(res.id);
            rerender();
            return;
        }
        values[key] = el.value;
        if (key === 'ComposerID') {
            values.AdditionalComposers = values.AdditionalComposers.filter(x => String(x) !== String(el.value));
            rerender();                                    // Co-Komponisten-Liste ohne den neuen Hauptkomponisten
            return;
        }
        updateMarks(false);
        emitChange();
    };
    root.addEventListener('input', onInput);
    root.addEventListener('change', onChangeEvt);

    // ---- Liturgische Sonntage (Entwurf: ohne Werk-ID) ----------------------------
    // Ein Eintrag = Anlass + Lesejahr (occId). Hinzufuegen/Aendern ueber dasselbe Fenster wie im
    // Archiv (OccasionEditorModal, Entwurfsmodus) — gespeichert wird erst beim Import.
    let occCache = o.occasions?.cache || null;          // { suggestions, origin, lyrics }
    let occChecked = null;                               // Set der angehakten occIds (null = Vorauswahl)
    let occManual = [];                                  // von Hand hinzugefuegte
    let occLoading = false;
    let occReq = 0;
    const occAi = o.occasions?.ai !== false;

    const occId = (s) => `${s.occasion_key}|${s.cycle ? String(s.cycle).toUpperCase() : ''}`;

    function occasionsEnabled() {
        if (!o.occasions || isCollection || !values.CategoryID) return false;
        const fn = o.occasions.enabledFor || defaultOccasionCategory;
        return !!fn(values.CategoryID, cats());
    }

    function occList() {
        const seen = new Set();
        const list = [];
        for (const s of [...(occCache?.suggestions || []), ...occManual]) {
            if (!s?.occasion_key || seen.has(occId(s))) continue;
            seen.add(occId(s));
            list.push(s);
        }
        return list;
    }

    function renderOccasions() {
        const box = root.querySelector('[data-wf-occ]');
        if (!box) return;
        const list = occList();
        if (occChecked === null && occCache) occChecked = new Set(list.filter(s => s.confidence !== 'low').map(occId));
        const origin = occCache?.origin && occCache.origin !== 'none' ? ` · text from ${escapeHtml(occCache.origin)}` : '';
        box.innerHTML = `
            <div class="cmp-occ-head">
                <span>Liturgical Year — Sundays</span>
                <span class="cmp-occ-actions">
                    ${occAi ? `<button type="button" class="cmp-mini-btn cmp-ai-btn" data-wf-occ-load>${occCache ? '↻ Ask AI again' : '✨ Suggest Sundays'}</button>` : ''}
                    ${occCache?.lyrics ? '<button type="button" class="cmp-mini-btn" data-wf-occ-text>📄 Text</button>' : ''}
                    ${(o.occasions?.catalog || []).length ? '<button type="button" class="cmp-mini-btn" data-wf-occ-edit title="Pick Sundays — same window as in the archive">✏️ Edit Sundays</button>' : ''}
                </span>
            </div>
            ${occLoading ? '<div class="cmp-muted">Reading the text and matching the Sunday readings…</div>' : ''}
            ${!occLoading && occCache && !list.length ? '<div class="cmp-muted">No clear Sunday found — add one with ✏️ Edit Sundays if you like.</div>' : ''}
            ${list.length ? `<div class="cmp-occ-suggest-head">Checked Sundays are assigned after the import${origin}</div>` : ''}
            ${list.map(s => `
                <label class="cmp-occ-row">
                    <input type="checkbox" data-wf-occ-id="${escapeHtml(occId(s))}"${occChecked?.has(occId(s)) ? ' checked' : ''}>
                    <span class="cmp-occ-label">${escapeHtml(s.label || s.occasion_key)}${s.cycle ? ` (${escapeHtml(s.cycle)})` : ''}</span>
                    ${s.confidence ? `<span class="cmp-occ-conf conf-${escapeHtml(s.confidence)}">${escapeHtml(s.confidence)}</span>` : '<span></span>'}
                    ${s.reason ? `<span class="cmp-occ-reason">${escapeHtml(s.reason)}</span>` : ''}
                </label>`).join('')}
            <pre class="wf-occ-text" data-wf-occ-textbox hidden>${escapeHtml(occCache?.lyrics || '')}</pre>`;
        box.querySelector('[data-wf-occ-load]')?.addEventListener('click', () => loadOccasions(true));
        box.querySelector('[data-wf-occ-text]')?.addEventListener('click', () => {
            const t = box.querySelector('[data-wf-occ-textbox]');
            t.hidden = !t.hidden;
        });
        box.querySelectorAll('[data-wf-occ-id]').forEach(cb => cb.addEventListener('change', () => {
            occChecked ||= new Set();
            if (cb.checked) occChecked.add(cb.dataset.wfOccId); else occChecked.delete(cb.dataset.wfOccId);
        }));
        box.querySelector('[data-wf-occ-edit]')?.addEventListener('click', openOccasionEditor);
        if (occAi && !occCache && !occLoading && values.Title.trim()) loadOccasions(false);
    }

    /**
     * „Edit Sundays": das Anlass-Fenster aus dem Archiv im Entwurfsmodus. Es bekommt die angehakten
     * Eintraege als Map<key, Set<'ALL'|'A'|'B'|'C'>> und liefert die neue Auswahl zurueck.
     */
    function openOccasionEditor() {
        const list = occList();
        const draft = new Map();
        for (const s of list) {
            if (!occChecked?.has(occId(s))) continue;
            if (!draft.has(s.occasion_key)) draft.set(s.occasion_key, new Set());
            draft.get(s.occasion_key).add(s.cycle ? String(s.cycle).toUpperCase() : 'ALL');
        }
        showOccasionEditor(null, (chosen) => {
            if (destroyed) return;
            const catalog = o.occasions?.catalog || [];
            const next = new Set();
            for (const [key, cycles] of chosen) {
                for (const token of cycles) {
                    const s = { occasion_key: key, cycle: token === 'ALL' ? null : token };
                    const id = occId(s);
                    next.add(id);
                    if (!list.some(x => occId(x) === id)) {
                        const c = catalog.find(x => x.key === key);
                        occManual.push({ ...s, label: c?.label || key, confidence: 'high', reason: 'added by hand' });
                    }
                }
            }
            occChecked = next;
            renderOccasions();
        }, { draft, catalog: o.occasions?.catalog || [] });
    }

    // ---- Aufnahmen (YouTube, wie in Complete) ------------------------------------
    // Gewaehlte Links legt der Aufrufer nach dem Import als ExternalLinks an (getLinks).
    let ytLinks = [];
    let ytQuery = '';                                   // beim ersten Zeichnen festgelegt, neu nur per „Search again"

    function currentYtQuery() {
        const cid = values.ComposerID;
        const comp = cid === AI ? composerName
            : (composers().find(c => String(c.ComposerID ?? c.id) === String(cid)) || null);
        const last = typeof comp === 'string' ? comp.split(',')[0].trim().split(' ').pop() : (comp?.LastName || '');
        const fields = { Title: values.Title.trim(), CategoryID: intOrNull(values.CategoryID) };
        return o.recordings?.queryFor ? o.recordings.queryFor(fields, last) : `${fields.Title} ${last}`.trim();
    }

    function renderRecordings() {
        const box = o.recordings?.mount || root.querySelector('[data-wf-yt]');
        if (!box) return;
        if (!ytQuery && values.Title.trim()) ytQuery = currentYtQuery();
        mountYtRecordings(box, {
            query: ytQuery,
            layout: o.recordings?.layout || 'row',
            isChosen: (url) => ytLinks.includes(url),
            onToggle: (url) => { ytLinks = ytLinks.includes(url) ? ytLinks.filter(u => u !== url) : [...ytLinks, url]; },
            onAgain: () => (ytQuery = currentYtQuery()),
        });
    }

    /**
     * Eigene Spalte (o.recordings.mount): nicht bei jedem Neuzeichnen des Formulars neu aufbauen —
     * ein laufendes Video soll weiterlaufen. Nur beim ersten Titel und beim Wechsel Einzelwerk/Sammelband.
     */
    let ytMountedFor = null;   // 'hidden' | Suchtext
    function syncExternalRecordings() {
        const box = o.recordings.mount;
        if (isCollection) {
            if (ytMountedFor !== 'hidden') { box.innerHTML = ''; ytMountedFor = 'hidden'; }
            return;
        }
        if (ytMountedFor !== null && ytMountedFor !== 'hidden') return;
        if (!values.Title.trim()) return;
        renderRecordings();
        ytMountedFor = ytQuery;
    }

    async function loadOccasions(force) {
        if (occLoading || (!force && occCache)) return;
        const title = values.Title.trim();
        if (!title) return;
        occLoading = true;
        const req = ++occReq;
        renderOccasions();
        try {
            const cid = values.ComposerID;
            const comp = cid === AI ? composerName
                : (composers().find(c => String(c.ComposerID ?? c.id) === String(cid)) || null);
            const composer = typeof comp === 'string' ? comp : (comp ? [comp.LastName, comp.FirstName].filter(Boolean).join(', ') : '');
            const d = await suggestAdhoc({ title, composer, voicing: values.Voicing || '', filename: o.occasions?.filename || '', subtitle: o.occasions?.subtitle || '' });
            if (destroyed || req !== occReq) return;
            occCache = d.error ? { suggestions: [], origin: 'none', lyrics: '', error: d.error } : { suggestions: d.suggestions || [], origin: d.lyrics_origin, lyrics: d.lyrics || '' };
            occChecked = null;
            o.occasions?.onLoaded?.(occCache);
        } catch (err) {
            if (!destroyed && req === occReq) occCache = { suggestions: [], origin: 'none', lyrics: '', error: err?.message };
        } finally {
            if (req === occReq) occLoading = false;
        }
        if (!destroyed) renderOccasions();
    }

    // ---- oeffentliche API --------------------------------------------------------
    function getFields() {
        const L = layout();
        const out = {
            Title: values.Title.trim(),
            CategoryID: intOrNull(values.CategoryID),
            Opus: values.Opus.trim() || null,
            Publisher: values.Publisher.trim() || null,
        };
        if (!L.composerHidden) {
            out.ComposerID = /^\d+$/.test(values.ComposerID) ? Number(values.ComposerID) : null;
            out.AdditionalComposers = values.AdditionalComposers.map(Number).filter(n => n > 0 && n !== out.ComposerID);
        }
        const v = L.visible;
        if (v.has('LanguageID')) out.LanguageID = intOrNull(values.LanguageID);
        if (v.has('Voicing')) out.Voicing = values.Voicing.trim() || null;
        if (v.has('Key')) out.Key = values.Key || null;
        if (v.has('Difficulty')) out.Difficulty = values.Difficulty || null;
        if (v.has('Duration')) out.Duration = formatDurationForNinox(values.Duration) || null;
        if (v.has('RehearsalsNeeded')) out.RehearsalsNeeded = values.RehearsalsNeeded === '' ? null : intOrNull(values.RehearsalsNeeded);
        if (v.has('Instruments')) out.Instruments = values.Instruments.trim() || null;
        if (v.has('TunesID')) out.TunesID = /^\d+$/.test(values.TunesID) ? Number(values.TunesID) : null;
        if (v.has('HymnalsID')) { out.HymnalsID = intOrNull(values.HymnalsID); out['Hymnal Number'] = intOrNull(values.HymnalNumber); }
        if (v.has('AlleluiaRefrain')) out.AlleluiaRefrain = intOrNull(values.AlleluiaRefrain);
        if (showToggles) {
            for (const t of TOGGLES) out[t] = values[t] ? 1 : 0;
            if (L.oneAndDoneHidden || isCollection) delete out.OneAndDone;
            out.LicenseSource = values.LicenseSource || null;
            out.CopyrightText = String(values.CopyrightText || '').trim() || null;
        }
        if (isCollection) out.IsCollection = 1;
        return out;
    }

    function getHints() {
        const L = layout();
        const h = {};
        if (!L.composerHidden && values.ComposerID === AI && composerName) h.composerName = composerName;
        if (L.visible.has('TunesID') && values.TunesID === AI && tuneName) h.tuneName = tuneName;
        return h;
    }

    function getLinks() {
        return isCollection ? [] : [...ytLinks];
    }

    function getOccasions() {
        if (!occasionsEnabled() || !occChecked) return [];
        return occList().filter(s => occChecked.has(occId(s))).map(toOccasionChoice);
    }

    function validate({ mark = true } = {}) {
        const miss = mark ? updateMarks(true) : missingList();
        if (mark && miss.length) {
            const first = root.querySelector(`[data-wf-field="${miss[0]}"] [data-wf]`);
            first?.focus();
            first?.scrollIntoView?.({ block: 'nearest' });
        }
        return { ok: miss.length === 0, missing: miss, labels: miss.map(f => FIELD_LABELS[f] || f) };
    }

    function setCategory(id) {
        const prev = values.CategoryID;
        values.CategoryID = isContainerId(id) ? '' : str(id);
        suggested.delete('CategoryID');
        // Kategorie-Vorgabe: Gregorianik bekommt Latin, wenn noch keine Sprache gewaehlt ist
        if (!values.LanguageID) {
            const langName = rules.defaultLanguageName({ CategoryID: values.CategoryID }, ctx());
            const lang = langName && languages().find(l => (l.Language || '').toLowerCase() === langName.toLowerCase());
            if (lang) values.LanguageID = str(lang.LanguageID ?? lang.id);
        }
        rerender();
        if (String(prev) !== String(values.CategoryID)) o.onCategoryChange?.(intOrNull(values.CategoryID), intOrNull(prev));
    }

    function setValues(partial = {}) {
        // Fokussiertes Feld zuerst festschreiben: sonst feuert sein change-Event erst beim
        // Neuzeichnen und schreibt den alten, getippten Wert ueber den neu gesetzten zurueck
        // (z. B. Titel-Vorschlag uebernehmen, Re-analyze nach dem Tippen).
        const active = document.activeElement;
        if (active && root.contains(active) && typeof active.blur === 'function') active.blur();
        for (const [k, val] of Object.entries(partial)) {
            if (k === 'composerName') { composerName = str(val).trim(); if (composerName && !/^\d+$/.test(values.ComposerID)) values.ComposerID = AI; continue; }
            if (k === 'tuneName') { tuneName = str(val).trim(); if (tuneName && !/^\d+$/.test(values.TunesID)) values.TunesID = AI; continue; }
            if (k === '_suggested') { (val || []).forEach(x => suggested.add(x)); continue; }
            if (k === 'Duration') { values.Duration = formatDurationForDisplay(val); continue; }
            if (k === 'Hymnal Number') { values.HymnalNumber = str(val); continue; }
            if (k === 'AdditionalComposers') { values.AdditionalComposers = additionalComposerIds({ ComposerID: values.ComposerID, AdditionalComposers: val }); continue; }
            if (TOGGLES.includes(k)) { values[k] = Number(val) === 1 || val === true; continue; }
            if (k in values) values[k] = k === 'ComposerID' || k === 'TunesID' ? (val ? String(val) : '') : str(val);
        }
        rerender();
    }

    render();

    return {
        element: root,
        getFields,
        getHints,
        getImportPayload: () => ({ fields: getFields(), ...getHints() }),
        getOccasions,
        getLinks,
        validate,
        missing: () => missingList(),
        setCategory,
        setValues,
        setCollection: (on) => { isCollection = !!on; rerender(); },
        refresh: () => rerender(),
        isCollection: () => isCollection,
        refreshOccasions: () => loadOccasions(true),
        destroy: () => {
            destroyed = true;
            root.removeEventListener('input', onInput);
            root.removeEventListener('change', onChangeEvt);
            root.remove();
        },
    };
}
