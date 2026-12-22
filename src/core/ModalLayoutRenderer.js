/**
 * /src/core/ModalLayoutRenderer.js
 * Generates HTML from Layout-JSON and initializes all field widgets
 *
 * Renders a service modal from a JSON layout definition.
 * Handles: SearchableSelect, auto-save, PDF preview, view-only mode.
 */

import { eventBus } from '/src/core/event-bus.js';
import { dataService } from '/src/core/data-service.js';
import { configService } from '/src/core/config-service.js';
import { notify } from '/src/core/notifications.js';
import { logger } from '/src/core/logger.js';
import { confirm } from '/src/core/confirmDialog.js';
import { SearchableSelect } from '/src/components/SearchableSelect.js';
import { PdfAnnotator } from '/src/components/PdfAnnotator.js';
import { modalManager } from '/src/components/modal-manager.js';
import { MUSIC_FIELD_REGISTRY, isSentinelValue, getSentinelOptions, FREE_TEXT_SENTINEL } from '/src/core/MusicFieldRegistry.js';
import { initBehaviors, buildMusicFieldsFromLayout } from '/src/core/ModalBehaviors.js';
import { authService } from '/src/core/auth-service.js';
import { splitOpusFromTitle, mergeOpus } from '/src/core/opus.js';
import { categoryOptionsHtml, categoryFamilyIds, isSubCategory, categoryDisplayLabel, CATEGORY_SLUG_ALIASES, STANDALONE_SUBCATEGORIES, gregorianCategoryIds } from '/src/core/archive-helpers.js';
import {
    KEY_OPTIONS, DIFFICULTY_OPTIONS, keyOpts, esc, selectOpts,
    formatDurationForDisplay, formatDurationForNinox, normalizeOpus, stripHtml, ytId
} from '/src/core/archive-helpers.js';
import { attachUsTimeInput, parseUsTime } from '/src/core/us-datetime.js';
import { LiturgicalCalendar } from '/modules/Services/LiturgicalCalendar.js';
import { liturgicalSeason } from '/src/core/LiturgicalCalculator.js';
import { parishToday, isDay, parseDay, weekdayOf, weekdayName, addDays, addYears, daysBetween, formatDay } from '/src/core/parish-time.js';
import { deriveOccasionFromDate } from '/src/core/occasion-key.js';
import { getChoirIdsForService } from '/src/core/service-choirs.js';
import { groupNoun } from '/src/core/group-type.js';
import { liturgicalDateOfRecord } from '/src/core/liturgical-date.js';
import { injectArchiveCSS, shortScoreFileLabel } from '/src/core/ModalArchiveCss.js';
import { mountArchiveCompletion, openArchivePiecesEditor, moveCollectionPieces } from '/src/core/ModalArchiveCompletion.js';
import { showServiceTunesPanel } from '/src/core/ModalTunesPanel.js';
import { pickRehearsalChoirs } from '/src/core/rehearsal-targets.js';
import { fileTypeKey } from '/src/core/file-type-names.js';
import { octavoChoirWorkIds } from '/src/core/choir-octavo.js';
import { PARTS_FOR_FIELD, guessMassPart, MASS_PARTS } from '/src/core/mass-parts.js';
import { SVC_SCHOOL, ritualByServiceType, ritualByTag } from '/src/core/rituals.js';
import { router } from '/src/core/router.js';
import { changedFields, refreshRecord, sameFormValue, unsetDefaults } from '/src/core/form-changes.js';
import { saveChangedFields, nameForEmail } from '/src/core/save-conflict.js';
import { showWhoElseIsHere } from '/src/core/editing-presence.js';
import { LICENSE_SOURCES } from '/src/core/license-report.js';
import { helpButtonHtml } from '/src/core/help-dialog.js';
import {
    READING_FIELDS, GOSPEL_VERSE_KEY, calendarReadings, calendarGospelVerse, readingsChanged,
    readingsSignature, ownGospelVerse, verseBelongsToDay,
} from '/src/core/service-readings.js';
import { generateReadingsOverview, clearReadingsOverview } from '/src/core/readings-overview.js';
export { injectArchiveCSS };

const DIALOG_ID = 'dynamicLayoutDialog';
const CSS_ID = 'dynamic-layout-css';
/* The closed dialog is emptied after this delay, so blur auto-saves and other async
   work started just before closing (choir toggle, mass-setting loader) can still
   read the fields. */
const DIALOG_RELEASE_DELAY_MS = 5000;

// ============================================================
// STATE
// ============================================================
let searchableInstances = {};
let _dialogSeq = 0;             // bumped on every open; a pending release for an older open is dropped
let _dialogReleased = false;    // dialog emptied after close → saves must not read the (missing) fields
const _inflightSaves = new Set();
/* Service dialog: the form as it read right after it was filled from the record, kept current
   by every save. A save sends only what reads differently (src/core/form-changes.js). */
let _formBase = null;
/* What the server had for the service when the form was filled: the base a save is checked
   against (src/core/save-conflict.js). Its own copy, because fullServiceRecord takes layout
   defaults and values as the form reads them. */
let _storedValues = null;
/* Values this user gave up in a conflict, key → { value, upTo }: a save that was read from the
   form before that decision (job.seq <= upTo) may still carry the value and does not send it. */
let _givenUp = {};
let _jobSeq = 0;
let _defaultedKeys = new Set();   // fields the form shows from a layout default, nothing is stored for them yet
let _saveQueue = Promise.resolve();   // saves of the dialog go to the server one after the other
let _stopPresence = null;             // ends "… also has this open" of the service dialog (editing-presence.js)
/* What the liturgical calendar has for the day of the service in the dialog: { id, cycle, verse,
   readings }, null until the readings-section behavior has looked it up and for a day without an
   entry. `readings` is null for an entry that is not filled in (src/core/service-readings.js). */
let _calendar = null;
let _overview = { readings: '' };     // the readings the AI overview of the service in the dialog was written for
let _overviewQueue = Promise.resolve();
let pdfPreview = null;
export let currentService = null;
// OLQA-Wochenende: alle Messen der Leiste — das Fenster gehört dem Master, Felder einer anderen Messe
// (z. B. One-&-Done-Button der 10:15) müssen trotzdem gerendert werden
let currentWeekendMasses = null;
let fullServiceRecord = null;
let isViewOnly = false;
let currentLayout = null;
// Werk-IDs (als String-Set), die dem Anlass DIESES Dienstes in WorkLiturgicalOccasion
// zugeordnet sind (lesejahr-bewusst). Treibt die Psalm-/Gospel-Acclamation-Auswahl.
// null = (noch) nicht geladen / nicht zutreffend → kein Narrowing.
let _occasionWorkIds = null;
let _serviceHasSchola = false;   // aktuelle Messe hat die Schola (Chor 17) zugeordnet
const CHOIR_SCHOLA = '17';

export let worksData = [];
let composerData = [];
let tunesData = [];

/**
 * Zeigt im offenen Service-Modal ein schwebendes Panel mit KI-vorgeschlagenen Hymn-Tunes
 * (flache Liste, keine Slot-Zuordnung). Wird über den globalen AI-Toggle ausgelöst.
 * Zweiter Aufruf schließt das Panel wieder (Toggle).
 */
// Tunes-Panel am Header frei verschiebbar machen (Pointer Events = Maus + Touch).
// Beim ersten Greifen von right- auf left/top-Positionierung umstellen, dann im
// Viewport gehalten. Drag-Koordinaten sind dynamisch → bewusst inline (kein CSS-State).
// AI-Tunes-Panel → ausgelagert nach ModalTunesPanel.js
let categoryData = [];
let filesData = [];
let fileTypesData = [];

// Archive-specific reference data (populated by showArchiveDetail)
let hymnalsData = [];
let languageData = [];
let liturgicalUseData = [];
let liturgicalYearData = [];
let externalLinksData = [];

// ============================================================
// VISIBLE-WHEN
// ============================================================
// Felder können `visibleWhen` deklarieren und werden dann nur unter passenden
// Bedingungen ins DOM gerendert. Unsichtbare Felder werden auch nicht im
// Save-Payload landen (getElementById gibt null zurück → Save-Loop skippt).
//
// Unterstützte Auslöser:
//   visibleWhen.feast:   Array von Feast-Codes — Service-Datum muss matchen
//                        (z. B. Sequenz nur an Ostern/Pfingsten/Fronleichnam/15.9.)
//   visibleWhen.notFeast: Array von Feast-Codes — Feld AUSblenden wenn das Datum matcht
//                        (z. B. Children's/OCIA Dismissal nicht an Aschermittwoch)
//   visibleWhen.service: Objekt von Property→Wert auf dem service-Objekt
//                        (z. B. {oneAndDone: true} für den One-and-Done-Button)
//   visibleWhen.placeholder: true  → Slot bleibt als leerer Spacer erhalten,
//                        sonst rückt der Spaltenflow auf (Default: rückt auf).
function isFieldVisible(field) {
    const vw = field?.visibleWhen;
    if (!vw || typeof vw !== 'object') return true;

    if ((Array.isArray(vw.feast) && vw.feast.length > 0) || (Array.isArray(vw.notFeast) && vw.notFeast.length > 0)) {
        const datum = svcLiturgicalDate();   // Sa-Vorabendmesse → Sonntag
        const code = datum ? LiturgicalCalendar.getFeastCodeForDate(String(datum).slice(0, 10)) : null;
        if (Array.isArray(vw.feast) && vw.feast.length > 0 && (!code || !vw.feast.includes(code))) return false;
        if (Array.isArray(vw.notFeast) && vw.notFeast.length > 0 && code && vw.notFeast.includes(code)) return false;
    }

    // visibleWhen.feastName: Regex auf den Titel des Dienstes (Dienste.Feast), z. B. „nativity|christmas" für alle
    // Weihnachtsmessen am 24. und 25.12. (der Feast-Code CHRISTMAS gilt nur für den 25.) — 13.11.2026
    if (typeof vw.feastName === 'string' && vw.feastName) {
        const name = String(currentService?.feast ?? getField(fullServiceRecord, 'Feast') ?? '');
        let re; try { re = new RegExp(vw.feastName, 'i'); } catch { re = null; }
        if (re && !re.test(name)) return false;
    }

    if (typeof vw.notFeastName === 'string' && vw.notFeastName) {
        const name = String(currentService?.feast ?? getField(fullServiceRecord, 'Feast') ?? '');
        let re; try { re = new RegExp(vw.notFeastName, 'i'); } catch { re = null; }
        if (re && re.test(name)) return false;
    }

    // Sonntage der Osterzeit (Ostersonntag bis einschl. Pfingsten): Sprinkling Rite statt Kyrie
    if (typeof vw.easterSundays === 'boolean') {
        if (isEasterSeasonSunday(String(svcLiturgicalDate() || '').slice(0, 10)) !== vw.easterSundays) return false;
    }

    if (vw.service && typeof vw.service === 'object') {
        const matches = s => Object.entries(vw.service).every(([key, expected]) => (s?.[key] ?? null) === expected);
        if (!matches(currentService) && !(currentWeekendMasses || []).some(matches)) return false;
    }

    // notService: Feld AUSblenden, wenn ALLE Bedingungen auf das Service-Objekt zutreffen
    // (z.B. Normalfelder bei der Easter Vigil ausblenden: notService.feast="Easter Vigil").
    if (vw.notService && typeof vw.notService === 'object') {
        const all = Object.entries(vw.notService).every(([key, expected]) => (currentService?.[key] ?? null) === expected);
        if (all) return false;
    }

    return true;
}

/** Liturgisches Datum des offenen Dienstes (Sa-Vorabendmesse → Sonntag), ISO oder ''. */
function svcLiturgicalDate() {
    // Beim Umschalten im wiederverwendeten Fenster steht in fullServiceRecord noch der vorige Dienst, während das
    // neue Layout schon gebaut wird — dann gilt der neue (currentService), sonst falsche Sichtbarkeiten (13.11.2026).
    const stale = fullServiceRecord && currentService && String(fullServiceRecord.id ?? '') !== String(currentService.id ?? '');
    return liturgicalDateOfRecord(stale ? currentService : (fullServiceRecord || currentService));
}

/** Sonntag zwischen Ostersonntag und Pfingsten (je einschliesslich)? */
function isEasterSeasonSunday(iso) {
    if (!isDay(iso) || weekdayOf(iso) !== 0) return false;
    const easter = LiturgicalCalendar.getEasterDate(Number(iso.slice(0, 4)));
    return iso >= easter && iso <= addDays(easter, 49);
}

function hasPlaceholderSlot(field) {
    const vw = field?.visibleWhen;
    if (vw?.placeholder !== true) return false;
    // visibleWhen.noPlaceholderFeastName: bei diesen Diensten (Titel-Regex) keine leere Zelle — z. B. Christmette ohne
    // Processional: dann stehen Proclamation und Opening Hymn nebeneinander (13.11.2026)
    if (typeof vw.noPlaceholderFeastName === 'string' && vw.noPlaceholderFeastName) {
        const name = String(currentService?.feast ?? getField(fullServiceRecord, 'Feast') ?? '');
        try { if (new RegExp(vw.noPlaceholderFeastName, 'i').test(name)) return false; } catch { /* ungültiges Muster: wie bisher */ }
    }
    return true;
}

/** True, wenn das Layout ein Psalm-/Gospel-Acclamation-Feld hat (→ Occasion-Werke laden). */
function _hasLiturgicalSundayField(layout) {
    return (layout?.sections || []).some(s => (s.fields || []).some(f => {
        if (f.type !== 'music-select') return false;
        const cat = f.overrides?.category || (f.registryKey && MUSIC_FIELD_REGISTRY[f.registryKey]?.category) || f.category;
        return cat === 'psalm' || cat === 'alleluia';
    }));
}

/**
 * Lädt die dem Anlass des aktuellen Dienstes zugeordneten Werk-IDs (WorkLiturgicalOccasion,
 * lesejahr-bewusst) nach `_occasionWorkIds`. Quelle ist die Kirchenjahr-Verknüpfung
 * (manuell/AI), nicht mehr die Titel-Konvention. Bei Fehler/keinem Anlass → null.
 */
async function loadOccasionWorkIds() {
    _occasionWorkIds = null;
    if (!fullServiceRecord) return;
    try {
        const feast = String(getField(fullServiceRecord, 'Feast') || '').trim();
        const datum = svcLiturgicalDate();   // Sa-Vorabendmesse → Sonntag
        const derived = datum ? deriveOccasionFromDate(datum) : null;
        const cycle = String(getField(fullServiceRecord, 'Jahreskreis') || '').trim().toUpperCase() || (derived?.cycle || '');
        // School Service (Typ 10): Stücke mit dem Anlass „School Service" (LITYEAR/SCHOOL);
        // Beerdigung/Hochzeit (7/8): Anlass „Funeral"/„Wedding" aus der Kirchenjahr-Zuordnung
        const typ = Number(getField(fullServiceRecord, 'Auswahl'));
        const fixedOcc = typ === SVC_SCHOOL ? 'LITYEAR/SCHOOL' : (ritualByServiceType(typ)?.key || '');
        if (!feast && !derived && !fixedOcc) return;
        const params = new URLSearchParams({ feast, date: datum, cycle });
        if (fixedOcc) params.set('occasion', fixedOcc);
        else if (derived) params.set('occasion', derived.occasionKey);
        const res = await fetch(`/api/occasion-works.php?${params.toString()}`, { credentials: 'same-origin' });
        const d = await res.json().catch(() => ({}));
        if (res.ok && Array.isArray(d.work_ids)) _occasionWorkIds = new Set(d.work_ids.map(String));
    } catch (e) {
        logger.warn('[occasion-works] load failed', e);
        _occasionWorkIds = null;
    }
}

// ============================================================
// STYLES
// ============================================================
/** Mülleimer nur, wenn der Benutzer Werke dieser Kategorie löschen darf (Assistent: keine Orgelstücke) */
const mayDeleteWorkFiles = (worksId) => {
    const all = dataService.get('Works') || [];
    return authService.canDeleteWork(all.find(x => String(x.id ?? x.fields?.WorksID ?? x.WorksID) === String(worksId)), all);
};

export function ensureStylesLoaded() {
    if (!document.getElementById(CSS_ID)) {
        const link = document.createElement('link');
        link.id = CSS_ID;
        link.rel = 'stylesheet';
        link.type = 'text/css';
        // Cache-Busting wie bei den Import-Map-URLs — sonst hängt der Browser auf alter CSS
        const v = document.querySelector('meta[name="app-version"]')?.content || Date.now();
        link.href = '/src/core/ModalLayoutRenderer.css?v=' + v;
        link.media = 'all';
        document.head.appendChild(link);
    }
}

// ============================================================
// HELPERS
// ============================================================
function getField(record, key) {
    if (!record) return '';
    return record.fields?.[key] ?? record[key] ?? '';
}

// Nach der Ninox→MariaDB-Migration ist `id` der echte PK. Der Frontend-Code
// greift historisch noch auf `<Name>ID` (WorksID, ComposerID, TunesID, TypeID)
// zu — das sind Ninox-Aliases, die es in MariaDB nicht mehr gibt.
// Dieser Helper fällt auf record.id zurück, damit Lookups nicht leer bleiben.
function getPk(record, aliasKey) {
    if (!record) return '';
    const v = record.fields?.[aliasKey] ?? record[aliasKey];
    if (v !== undefined && v !== null && v !== '') return String(v);
    return record.id !== undefined && record.id !== null ? String(record.id) : '';
}

// Lookup-Indexes (werden beim Modal-Open aufgebaut, gecachet pro Modal-Lifecycle)
let _categoryIdByName = null;     // 'hymntune' → '4'
let _composerNameById = null;     // '544' → 'John Smith'
let _tuneNameById = null;         // '12' → 'OLD HUNDREDTH'
let _workLabelCache = null;
let _hymnFamilyIds = null;   // IDs der HymnTune-Familie — entscheidet, ob ein Label den Komponisten zeigt       // 'workId|category' → label-string
let _fileTypeNameById = null;     // typeId → 'cantor'
let _fileTypesByWorkId = null;    // workId → Set<lowercase typeName>
let _worksById = null;            // workId → workRecord
let _worksByCategory = null;      // categoryId → Work[]
let _octavoChoirCache = null;     // { works, files, n, ids:Set } — Stücke anderer Rubriken mit Octavo (choir-octavo.js)
let _litUseIdByName = null;       // 'funeral' → '42'
let _litYearIdByName = null;      // 'wedding' → '23' (neues LiturgicalYear-System)
let _masterWorkIds = null;        // Set<string> — work-IDs mit Kindern (Sammelband, Messe-Ordinarium)
let _hymnalNameById = null;       // hymnalId → hymnalName

let _workUsageIndex = null;       // workId → [{date:'YYYY-MM-DD', sid:'dienstId'}] (Repertoire-Rotation)

// Lookup-Indizes (u. a. die Werk-Beschriftungen der Auswahllisten) nur neu bauen, wenn sich die Stammdaten geändert
// haben — sonst kostet jedes Öffnen/Umschalten eines Dienstes ~0,5 s (13.11.2026, Weihnachts-Leiste).
const LOOKUP_TABLES = new Set(['Works', 'Composer', 'Tunes', 'Category', 'Files', 'FileTypes', 'Hymnals']);
let _lookupDirty = true;
let _lookupSig = null;
eventBus.on('data:updated', (e) => { if (!e?.table || LOOKUP_TABLES.has(e.table)) _lookupDirty = true; });
eventBus.on('data:loaded', (e) => { if (!e?.table || LOOKUP_TABLES.has(e.table)) _lookupDirty = true; });
function _ensureLookupIndexes() {
    const arrs = [worksData, composerData, tunesData, categoryData, filesData, fileTypesData, hymnalsData];
    const sig = arrs.map(a => (a || []).length).join('|');
    if (_lookupDirty || !_lookupSig || _lookupSig.sig !== sig || _lookupSig.arrs.some((a, i) => a !== arrs[i])) {
        _resetLookupIndexes();
        _lookupDirty = false;
        _lookupSig = { sig, arrs };
    } else {
        _workUsageIndex = null;   // Rotations-Hinweise hängen an den Diensten — die bauen sich bei Bedarf neu
    }
}

// Fertige <option>-Listen je Feld (ohne Auswahl): gleiche Werkliste → gleiches HTML. Spart beim Öffnen/Umschalten
// eines Dienstes das Neuaufbauen aus ~22.000 Werken je Feld (13.11.2026). Wird mit den Lookup-Indizes geleert.
const _optionsHtmlCache = new Map();

function _resetLookupIndexes() {
    _optionsHtmlCache.clear();
    _workUsageIndex = null;       // lazy — wird beim ersten Rotations-Hint gebaut
    _categoryIdByName = new Map();
    for (const c of (categoryData || [])) {
        const name = String(getField(c, 'Category') || '').toLowerCase();
        const id = getPk(c, 'CategoryID');
        if (name && id) _categoryIdByName.set(name, id);
    }
    // Unterrubriken zusaetzlich unter ihrem KURZNAMEN eintragen: die Kategorie heisst
    // „Liturgy (Alleluia)", die Registry fragt aber nach `category: 'alleluia'`.
    // Nur wenn der Kurzname nicht schon eine echte Kategorie ist — die gewinnt immer
    // (z.B. bliebe 'text' die eigenstaendige Rubrik Text, nicht „Liturgy (Text)").
    // Nach ID aufsteigend, damit die Vergabe bei gleichem Kurznamen STABIL ist: seit es
    // sowohl „Liturgy (Alleluia)" als auch „Gregorian Chant (Alleluia)" gibt, heissen
    // beide kurz „Alleluia". Die aeltere (kleinere ID) behaelt den Kurznamen — sonst haette
    // die Reihenfolge der Kategorie-Tabelle entschieden, welchen Bestand der Slot zeigt.
    const subs = (categoryData || []).filter(isSubCategory)
        .slice().sort((a, b) => Number(getPk(a, 'CategoryID')) - Number(getPk(b, 'CategoryID')));
    for (const c of subs) {
        const short = categoryDisplayLabel(c).replace(/^↳\s*/, '').toLowerCase();
        const id = getPk(c, 'CategoryID');
        if (short && id && !_categoryIdByName.has(short)) _categoryIdByName.set(short, id);
    }
    // Umbenannte Rubriken: der alte Registry-Slug muss weiter auf die Kategorie zeigen.
    // „Psalm" heisst inzwischen „Liturgy (Responsorial Psalm)", die Musik-Slots und die
    // gespeicherten Layouts fragen aber nach 'psalm'. Siehe CATEGORY_SLUG_ALIASES.
    for (const [slug, short] of Object.entries(CATEGORY_SLUG_ALIASES)) {
        if (!_categoryIdByName.has(slug) && _categoryIdByName.has(short)) {
            _categoryIdByName.set(slug, _categoryIdByName.get(short));
        }
    }
    // Slugs koennen ohne Leerzeichen geschrieben sein (z.B. 'hymntune' fuer „Hymn Tune").
    // Jeden Schluessel daher zusaetzlich in der leerzeichenlosen Form ablegen — auch hier
    // gewinnt ein bereits belegter Schluessel.
    for (const [name, id] of [..._categoryIdByName]) {
        const squashed = name.replace(/\s+/g, '');
        if (squashed !== name && !_categoryIdByName.has(squashed)) _categoryIdByName.set(squashed, id);
    }
    _composerNameById = new Map();
    for (const c of (composerData || [])) {
        const id = getPk(c, 'ComposerID');
        if (!id) continue;
        const name = `${getField(c, 'FirstName') || ''} ${getField(c, 'LastName') || ''}`.trim();
        _composerNameById.set(id, name);
    }
    _tuneNameById = new Map();
    for (const t of (tunesData || [])) {
        const id = getPk(t, 'TunesID');
        if (id) _tuneNameById.set(id, getField(t, 'Tune') || '');
    }
    _fileTypeNameById = new Map();
    for (const ft of (fileTypesData || [])) {
        const id = getPk(ft, 'TypeID');
        if (id) _fileTypeNameById.set(id, fileTypeKey(getField(ft, 'Type')));
    }
    // Pre-Index Files nach Work-ID (Set von Type-Namen). Spart O(n) Filter-Loops in workHasFileOfType.
    _fileTypesByWorkId = new Map();
    for (const f of (filesData || [])) {
        const wid = String(getField(f, 'WorksID') || '');
        if (!wid) continue;
        const ftId = getField(f, 'FileTypes');
        const name = ftId ? (_fileTypeNameById.get(String(ftId)) || '')
                          : fileTypeKey(getField(f, 'FileType'));
        if (!name) continue;
        if (!_fileTypesByWorkId.has(wid)) _fileTypesByWorkId.set(wid, new Set());
        _fileTypesByWorkId.get(wid).add(name);
    }
    // Pre-Index Works nach ID + Category.
    _worksById = new Map();
    _worksByCategory = new Map();
    for (const w of (worksData || [])) {
        const wid = getPk(w, 'WorksID');
        if (wid) _worksById.set(wid, w);
        const cid = String(getField(w, 'CategoryID') || '');
        if (cid) {
            if (!_worksByCategory.has(cid)) _worksByCategory.set(cid, []);
            _worksByCategory.get(cid).push(w);
        }
    }
    _workLabelCache = new Map();
    _hymnFamilyIds = null;
    _litUseIdByName = new Map();
    for (const lu of (liturgicalUseData || [])) {
        const name = String(getField(lu, 'LiturgicalUse') || '').toLowerCase();
        const id = getPk(lu, 'LiturgicalUseID');
        if (name && id) _litUseIdByName.set(name, id);
    }
    _litYearIdByName = new Map();
    for (const ly of (liturgicalYearData || [])) {
        const name = String(getField(ly, 'Label') || '').toLowerCase();
        const id = getPk(ly, 'LiturgicalYearID') || String(ly.id ?? ly.fields?.id ?? '');
        if (name && id) _litYearIdByName.set(name, String(id));
    }
    // Phase 4: Master/Edition-Indexes fuer die Buchungs-Dropdowns
    _masterWorkIds = new Set();
    for (const w of (worksData || [])) {
        const pid = getField(w, 'ParentWorkID');
        if (pid) _masterWorkIds.add(String(pid));
    }
    _hymnalNameById = new Map();
    for (const h of (hymnalsData || [])) {
        const id = getPk(h, 'HymnalsID');
        const name = getField(h, 'Name') || '';
        if (id && name) _hymnalNameById.set(id, name);
    }
}

// ============================================================
// REPERTOIRE-ROTATION (zuletzt gesungen / Wiederholungs-Warnung)
// ============================================================

// Alle Dienste-Spalten, die Works-IDs halten (Union über alle Layouts).
const MUSIC_SLOT_KEYS = ['Opening Hymn', 'Offertory', 'Communion', 'Closing', 'PostCommunionAnthem',
    'Processional', 'Recessional', 'Introit', 'Kyrie', 'Gloria', 'Holy', 'Mystery', 'Amen', 'Agnus',
    'PsalmNumber', 'Gospel', 'SequenceWorkID', 'DistributionOfAshes', 'Procession of the Bride', 'Presentation of the Flowers',
    'Song of Farewell', 'ChoirPiece1', 'ChoirPiece2', 'ChoirPiece3', 'ChoirPiece4', 'ChoirPiece5',
    'ChoirPiece6', 'ChoirPiece7', 'ChoirPiece8', 'ChoirPiece9', 'ChoirPiece10',
    'ChoirPiece11', 'ChoirPiece12', 'ChoirPiece13', 'ChoirPiece14', 'ChoirPiece15', 'ChoirPiece16', 'ChoirPiece17', 'ChoirPiece18', 'ChoirPiece19', 'ChoirPiece20',
    // Holy Thursday (Mass of the Lord's Supper)
    'PresentationHolyOils', 'WashingOfFeet1', 'WashingOfFeet2', 'WashingOfFeet3', 'UniversalPrayers',
    'ProcessionalHymn1', 'ProcessionalHymn2', 'ProcessionalHymn3', 'ProcessionalHymn4', 'TantumErgo',
    // Good Friday (Celebration of the Lord's Passion)
    'Passion', 'ShowingOfTheHolyCross',
    'AdorationOfTheHolyCross1', 'AdorationOfTheHolyCross2', 'AdorationOfTheHolyCross3', 'AdorationOfTheHolyCross4',
    // Tenebrae (Office, typCode 17)
    'TenebraePsalm1', 'TenebraeAnthem1', 'TenebraePsalm2', 'TenebraeAnthem2',
    'TenebraePsalm3', 'TenebraeAnthem3', 'NuncDimittis',
    // Lessons and Carols (typCode 45)
    'Lesson1Music', 'Lesson2Music', 'Lesson3Music', 'Lesson4Music', 'Lesson5Music', 'Lesson6Music', 'Lesson7Music', 'Lesson8Music', 'Lesson9Music', 'VesperResponsory',
    // Lauds (Morning Prayer, Office, typCode 18) — Opening Hymn nutzt 'Opening Hymn'
    'LaudsIntroduction', 'LaudsPsalm1', 'LaudsPsalm2', 'LaudsCanticle',
    // Vespers (Evening Prayer, typCode 16) — Hymn/Closing nutzen 'Opening Hymn'/'Closing'
    'Prelude', 'Postlude', 'VesperPsalm1', 'VesperPsalm2', 'VesperCanticle', 'Magnificat',
    // Easter Vigil (Osternacht)
    'VigilPsalm1', 'VigilPsalm2', 'VigilPsalm3', 'SolemnAlleluia', 'LitanyOfTheSaints',
    'BlessingOfWater', 'RiteOfBaptism', 'SprinklingRite', 'VigilHymn'];

// Nur für Kategorien sinnvoll, bei denen Wiederholung ein Planungsfehler wäre.
// Mass-Parts (liturgy) und Psalm/Alleluia (Lektionar) wiederholen sich gewollt.
const ROTATION_CATEGORIES = new Set(['hymntune', 'choir', 'organ', 'other']);

/** Nutzungs-Index lazy bauen: workId → [{date, sid}] aus allen Dienste-Slots. */
function getWorkUsage(workId) {
    if (!_workUsageIndex) {
        _workUsageIndex = new Map();
        for (const raw of (dataService.get('Dienste') || [])) {
            const r = raw.fields || raw;
            const date = String(r.Datum || '').slice(0, 10);
            if (!date) continue;
            // NUR reguläre Messen zählen = ServiceType „Service" (id 1). Die `Category`-Spalte in
            // ServiceTypes ist NUR für die Modal-Zuordnung, NICHT für Messen-Statistik (sonst würden
            // z.B. Station of the Cross / Schulgottesdienst mitgezählt). Rotation gilt nur für Messen.
            const typeCode = Number(r.Auswahl ?? r.typ_code ?? r.TypCode ?? 0);
            if (typeCode !== 1) continue;
            const sid = String(raw.id ?? r.id ?? r.DiensteID ?? '');
            for (const k of MUSIC_SLOT_KEYS) {
                const v = r[k];
                if (!v || isSentinelValue(v)) continue;
                const key = String(v);
                if (!_workUsageIndex.has(key)) _workUsageIndex.set(key, []);
                _workUsageIndex.get(key).push({ date, sid });
            }
        }
        for (const arr of _workUsageIndex.values()) arr.sort((a, b) => a.date.localeCompare(b.date));
    }
    return _workUsageIndex.get(String(workId)) || [];
}

// Öffnet das Detail-/Archiv-Modal zu einem Werk (Layout via CategoryID auflösen).
// Export: auch vom Tunes-Panel (Doppelklick auf Vorschlag) genutzt.
export async function openWorkDetailById(workId, opts = {}) {
    if (!workId || isSentinelValue(workId)) { notify.info('No entry selected'); return; }
    const rec = (dataService.get('Works') || []).find(w => String(w.id ?? w.WorksID) === String(workId));
    if (!rec) { notify.warning('Work not found'); return; }
    const fallback = { '1': 'archive-choir', '2': 'archive-organ', '3': 'archive-orchestra', '4': 'archive-hymn', '5': 'archive-psalm', '6': 'archive-liturgy', '8': 'archive-instruments', '9': 'archive-alleluia', '12': 'archive-organ', '13': 'archive-organ-plus' };
    const catId = String(getField(rec, 'CategoryID') ?? '');
    const cat = (dataService.get('Category') || []).find(c => String(c.CategoryID ?? c.id) === catId);
    const layoutName = cat?.Modal || fallback[catId];
    if (!layoutName) { notify.warning('No layout for this work'); return; }
    const layout = await loadLayout(layoutName);
    if (!layout) { notify.error('Could not load layout'); return; }
    await showArchiveDetail(layout, workId, opts);
}

/** Tooltip-Styles per JS injizieren — unabhängig vom (evtl. gecachten) Stylesheet. */
function ensureRotationHintStyle() {
    if (document.getElementById('rotation-hint-css')) return;
    const s = document.createElement('style');
    s.id = 'rotation-hint-css';
    s.textContent = `
    .dynamic-layout-dialog .music-field-row[data-rot-hint]{position:relative}
    .dynamic-layout-dialog .music-field-row[data-rot-hint]:hover::after{
        content:attr(data-rot-hint);position:absolute;left:0;top:calc(100% + 4px);z-index:80;
        max-width:320px;width:max-content;padding:6px 10px;background:#0f1120;
        border:1px solid rgba(255,255,255,.14);border-radius:7px;box-shadow:0 8px 24px rgba(0,0,0,.5);
        font-size:11.5px;line-height:1.4;color:#64748b;font-weight:400;text-transform:none;letter-spacing:0;
        white-space:normal;pointer-events:none}
    .dynamic-layout-dialog .music-field-row.rot-warn[data-rot-hint]:hover::after{color:#fbbf24;border-color:rgba(251,191,36,.4)}
    .dynamic-layout-dialog .music-field-row.rot-fresh[data-rot-hint]:hover::after{color:#4ade80;border-color:rgba(74,222,128,.35)}
    .dynamic-layout-dialog .music-field-row.rot-warn .field-label::after{content:' \\25CF';color:#fbbf24;font-size:9px;vertical-align:middle}`;
    document.head.appendChild(s);
}

/** Setzt den Rotations-Hinweis als Hover-Tooltip am Feld (kein Inline-Element — Layout bleibt unberührt). */
function renderRotationHint(sel, workId) {
    ensureRotationHintStyle();
    const row = sel.closest('.music-field-row');
    if (!row) return;
    const remove = () => { delete row.dataset.rotHint; row.classList.remove('rot-warn', 'rot-info', 'rot-fresh'); };
    if (!workId || isSentinelValue(workId)) { remove(); return; }

    const refDate = parseDay(String(getField(fullServiceRecord, 'Datum') || '').slice(0, 10)) || parishToday();
    const ownSid = String(currentService?.id ?? '');
    const usage = getWorkUsage(workId).filter(u => u.sid !== ownSid && isDay(u.date));
    const past = usage.filter(u => u.date <= refDate);
    const future = usage.filter(u => u.date > refDate);

    const yearAgo = addYears(refDate, -1);
    const count12 = past.filter(u => u.date >= yearAgo).length;
    const last = past.length ? past[past.length - 1].date : null;
    const daysSince = last ? daysBetween(last, refDate) : null;

    let cls, text;
    const fmtD = (d) => { const [y, m, dd] = d.split('-'); return `${m}/${dd}/${y}`; };
    if (!last) {
        cls = 'rot-fresh'; text = '✓ never used';
    } else if (daysSince <= 60) {
        cls = 'rot-warn';
        text = `⚠ last used ${daysSince <= 14 ? daysSince + ' days' : Math.round(daysSince / 7) + ' weeks'} ago (${fmtD(last)})${count12 > 1 ? ` · ${count12}× in 12 mo.` : ''}`;
    } else if (daysSince <= 365) {
        cls = 'rot-info';
        text = `last used on ${fmtD(last)}${count12 > 1 ? ` · ${count12}× in 12 mo.` : ''}`;
    } else {
        cls = 'rot-fresh'; text = `✓ not used for ${Math.floor(daysSince / 365)}+ year(s) (${fmtD(last)})`;
    }
    if (future.length) text += ` · also planned for ${fmtD(future[0].date)}`;

    row.dataset.rotHint = text;
    row.classList.remove('rot-warn', 'rot-info', 'rot-fresh');
    row.classList.add(cls);
}

function getCategoryId(categoryName) {
    if (!_categoryIdByName) _resetLookupIndexes();
    return _categoryIdByName.get(String(categoryName || '').toLowerCase()) || null;
}

// Kategorie-Slugs, die in der MusicFieldRegistry selbst vorkommen ('alleluia', 'psalm', …).
// Einmal aufgebaut, danach gecacht.
let _registrySlugs = null;
function registrySlugs() {
    if (_registrySlugs) return _registrySlugs;
    _registrySlugs = new Set();
    for (const e of Object.values(MUSIC_FIELD_REGISTRY || {})) {
        if (e?.category) _registrySlugs.add(String(e.category).toLowerCase());
        for (const c of (e?.categories || [])) _registrySlugs.add(String(c).toLowerCase());
    }
    // Kurznamen umbenannter Rubriken zaehlen genauso als „hat einen eigenen Slug" —
    // sonst zoege der Familien-Filter „Liturgy" die Rubrik in die Messteil-Slots.
    for (const short of Object.values(CATEGORY_SLUG_ALIASES)) _registrySlugs.add(short);
    // Ebenso die eigenstaendigen Unterrubriken („Organ +", „4 Hands & Feet"): sie duerfen
    // nicht ueber die Rubrik „Organ" in die Orgel-Slots rutschen.
    for (const short of STANDALONE_SUBCATEGORIES) _registrySlugs.add(short);
    return _registrySlugs;
}

/**
 * Alle IDs, die ein Kategorie-Slug abdeckt. Wichtig fuer reine Klammer-Rubriken:
 * „liturgy" traegt selbst keine Werke mehr, die Messteile liegen in „Liturgy (Music)"
 * bzw. „Liturgy (Mass Settings)". Ohne diese Aufloesung blieben die Messteil-Slots leer.
 *
 * ABER: Eine Unterrubrik, die einen EIGENEN Slug in der Registry hat, wird ueber diesen
 * angesprochen und nicht ueber die Rubrik. „Liturgy (Alleluia)" gehoert zwar unter Liturgy,
 * hat aber `category: 'alleluia'` (Gospel Acclamation) — die 173 Alleluias haben in den
 * Messteil-Slots (Kyrie, Gloria, Sanctus …) nichts verloren. Genau der Bestand, der vor der
 * Aufteilung in „Liturgy" lag, kommt so wieder heraus.
 *
 * Jede Kategorie, die keine Klammer-Rubrik ist, liefert genau ihre eigene ID.
 */
function getCategoryIds(categoryName) {
    const slug = String(categoryName || '').toLowerCase();
    const id = getCategoryId(slug);
    if (!id) return [];
    const family = categoryFamilyIds(categoryData || [], id).map(String);
    if (family.length < 2) return family;
    const cats = categoryData || [];
    return family.filter(fid => {
        if (String(fid) === String(id)) return true;
        const c = cats.find(x => String(getPk(x, 'CategoryID')) === String(fid));
        if (!c) return true;
        const short = categoryDisplayLabel(c).replace(/^↳\s*/, '').toLowerCase();
        if (!short || short === slug || !registrySlugs().has(short)) return true;
        // Nur ausschliessen, wenn der Slug tatsaechlich AUF DIESE Unterrubrik zeigt.
        // „Gregorian Chant (Alleluia)" heisst zwar kurz „Alleluia", aber der Slug
        // 'alleluia' fuehrt zu „Liturgy (Alleluia)" — die Gesaenge gehoeren also weiterhin
        // zur Familie „Gregorian Chant" und duerfen nicht herausfallen.
        return String(getCategoryId(short)) !== String(fid);
    });
}

function getComposerName(composerId) {
    if (!composerId) return '';
    if (!_composerNameById) _resetLookupIndexes();
    return _composerNameById.get(String(composerId)) || '';
}

// AdditionalComposers (Migration 029): JSON-Array / JSON-String / Komma-Liste → ID-Liste.
function _parseComposerIdList(v) {
    if (Array.isArray(v)) return v.map(String).filter(Boolean);
    if (typeof v === 'string' && v.trim()) {
        const s = v.trim();
        if (s.startsWith('[')) { try { return JSON.parse(s).map(String).filter(Boolean); } catch { return []; } }
        return s.split(',').map(x => x.trim()).filter(Boolean);
    }
    return [];
}

// Alle Komponisten eines Werks (Haupt + zusätzliche), gleichwertig mit „ · " verkettet.
function getComposerNamesFromWork(work) {
    const ids = [];
    const primary = getField(work, 'ComposerID');
    if (primary != null && String(primary) !== '') ids.push(String(primary));
    for (const id of _parseComposerIdList(getField(work, 'AdditionalComposers'))) {
        if (!ids.includes(id)) ids.push(id);
    }
    return ids.map(getComposerName).filter(Boolean).join(' · ');
}

function getTuneName(tuneId) {
    if (!tuneId) return '';
    if (!_tuneNameById) _resetLookupIndexes();
    return _tuneNameById.get(String(tuneId)) || '';
}

function createWorkLabel(work, categoryName) {
    if (!_workLabelCache) _resetLookupIndexes();
    const wid = String(getField(work, 'WorksID') || work.id || '');
    const cacheKey = `${wid}|${categoryName}`;
    const cached = _workLabelCache.get(cacheKey);
    if (cached !== undefined) return cached;

    // Opus steht nie im Titel (src/core/opus.js) — in der Auswahl wie in der Archivliste voranstellen
    // („BWV 611, Christum wir sollen loben"), damit man weiter nach der Nummer suchen kann.
    const opus = String(getField(work, 'Opus') || '').trim();
    const rawTitle = getField(work, 'Title') || 'Unknown';
    const title = opus ? `${opus}, ${rawTitle}` : rawTitle;
    const tuneId = getField(work, 'TunesID');
    const jahreskreis = getField(work, 'Jahreskreis');

    let label;
    if (categoryName === 'hymntune') {
        // Ohne Hymnal-Nummer — die braucht in der Auswahl niemand (Hymnal steht rechts in der Zeile)
        const tuneName = getTuneName(tuneId);
        label = `${title}${tuneName ? ` (${tuneName})` : ''}`;
        // Werke aus FREMDEN Rubriken, die in einem Hymnen-Dropdown auftauchen (Chorsätze,
        // Klavier, Piano +, Other Instruments …), bekommen den Komponisten angehängt. Ohne das
        // stehen dort gleichnamige Zeilen ohne Unterschied — z.B. „Ave Maria" von Schubert und
        // von Bach/Gounod. Reine Hymn-Tunes behalten ihr Tune-Format ohne Komponist.
        if (!_hymnFamilyIds) _hymnFamilyIds = new Set(getCategoryIds('hymntune'));
        if (!_hymnFamilyIds.has(String(getField(work, 'CategoryID')))) {
            const comp = getComposerNamesFromWork(work);
            if (comp) label += ` – ${comp}`;
        }
    } else if ((categoryName === 'psalm' || categoryName === 'alleluia') && jahreskreis) {
        const comp = getComposerNamesFromWork(work);
        label = `${title} (${jahreskreis})${comp ? ` – ${comp}` : ''}`;
    } else {
        const comp = getComposerNamesFromWork(work);
        label = `${title}${comp ? ` – ${comp}` : ''}`;
    }
    _workLabelCache.set(cacheKey, label);
    return label;
}

/** "Sunday, October 18, 2026" */
function formatDateDisplay(isoDate) {
    if (!isoDate) return '';
    return formatDay(String(isoDate).split('T')[0], 'full');
}

function formatTime(timeStr) {
    if (!timeStr) return '';
    const [h, m] = timeStr.split(':');
    const hour = parseInt(h, 10);
    return `${hour % 12 || 12}:${m} ${hour >= 12 ? 'PM' : 'AM'}`;
}

/** View text of the License field: "OneLicense · 93604", or an en dash when nothing is set. */
function licenseViewText(source, number) {
    const label = LICENSE_SOURCES.find(o => o.value === source)?.label || source;
    return [label, number].filter(Boolean).join(' · ') || '\u2013';
}

function escapeAttr(str) {
    return String(str || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// ============================================================
// FILTER WORKS
// ============================================================

function getFilteredWorks(field) {
    const category = field.overrides?.category || field.registryKey && MUSIC_FIELD_REGISTRY[field.registryKey]?.category || field.category || 'all';
    const requireTag = field.overrides?.requireTag || false;
    const tagFilter = field.overrides?.tagFilter || '';
    const categories = field.overrides?.categories || (field.registryKey && MUSIC_FIELD_REGISTRY[field.registryKey]?.categories) || null;
    const includeByTag = field.overrides?.includeByTag || '';
    const includeByTagsAll = Array.isArray(field.overrides?.includeByTagsAll) ? field.overrides.includeByTagsAll : null;

    if (!_worksByCategory) _resetLookupIndexes();
    const tagFilterLower = tagFilter.toLowerCase();
    // Seit Migration 005 stehen Tags als LiturgicalUse-IDs in der M:N-Tabelle
    // WorkLiturgicalUse. Der tagFilter-String (z.B. "funeral") wird über
    // liturgicalUseData auf die ID aufgelöst und gegen w.LiturgicalUse geprüft.
    const litUseId = requireTag && tagFilter ? _litUseIdByName?.get(tagFilterLower) : null;
    const litYearId = requireTag && tagFilter ? _litYearIdByName?.get(tagFilterLower) : null;
    const workHasRelId = (w, fieldName, relId) => {
        const v = w[fieldName] ?? w.fields?.[fieldName];
        if (Array.isArray(v)) return v.map(String).includes(String(relId));
        if (typeof v === 'string' && v) {
            const list = v.startsWith('[')
                ? (() => { try { return JSON.parse(v).map(String); } catch { return []; } })()
                : v.split(',').map(s => s.trim()).filter(Boolean);
            return list.includes(String(relId));
        }
        return false;
    };
    const workHasLitUseId = (w, litUseId) => workHasRelId(w, 'LiturgicalUse', litUseId);
    // Tag-Matching nach NAME: LiturgicalYear ODER (Alt) LiturgicalUse ODER Works.Tags-Freitext.
    // Letzteres deckt aus LiturgicalUse migrierte Funktions-Tags ab (alleluia/communion/
    // closing hymn/liturgy …), nachdem die LiturgicalUse-Tabelle geleert wurde.
    const workHasTagName = (w, name) => {
        const lc = String(name).toLowerCase();
        const lyId = _litYearIdByName?.get(lc);
        if (lyId && workHasRelId(w, 'LiturgicalYear', lyId)) return true;
        const luId = _litUseIdByName?.get(lc);
        if (luId && workHasRelId(w, 'LiturgicalUse', luId)) return true;
        return (getField(w, 'Tags') || getField(w, 'tags') || '').toLowerCase().includes(lc);
    };
    // Hochzeit/Beerdigung (seit 02.10.2026): nur die Kirchenjahr-Zuordnung (WorkLiturgicalOccasion
    // LITYEAR/WEDDING bzw. LITYEAR/FUNERAL) zählt, nicht das Schlagwort in Works.Tags.
    const ritualKey = ritualByTag(tagFilterLower)?.tag;
    const ritualIds = ritualKey && currentLayout?.name === ritualKey ? _occasionWorkIds : null;
    const matchesTag = (w) => {
        if (!requireTag || !tagFilter) return true;
        if (ritualIds) return ritualIds.has(String(getPk(w, 'WorksID')));
        // Neues System (LiturgicalYear) ODER altes System (LiturgicalUse) — beide gelten
        if (litYearId && workHasRelId(w, 'LiturgicalYear', litYearId)) return true;
        if (litUseId) return workHasRelId(w, 'LiturgicalUse', litUseId);
        if (litYearId) return false; // Year-Option existiert, Work hat sie nicht, kein Use-Fallback nötig
        // Fallback: altes Tags-String-Feld (Backwards-Compat für Records vor Migration)
        const tags = (getField(w, 'Tags') || getField(w, 'tags') || '').toLowerCase();
        return tags.includes(tagFilterLower);
    };

    // Basis-Liste aus Kategorie-Filter
    let base;
    if (category === 'all') {
        base = requireTag ? worksData.filter(matchesTag) : [...worksData];
    } else if (categories && categories.length > 0) {
        // Multi-category filter — Maps geben uns O(1) pro Kategorie statt O(n) Filter
        base = [];
        for (const c of categories) {
            for (const catId of getCategoryIds(c)) {
                const list = _worksByCategory.get(catId) || [];
                for (const w of list) if (matchesTag(w)) base.push(w);
            }
        }
    } else {
        const catIds = getCategoryIds(category);
        base = [];
        for (const catId of catIds) {
            const list = _worksByCategory.get(catId) || [];
            for (const w of list) if (!requireTag || matchesTag(w)) base.push(w);
        }
    }

    // Feld bietet Chorstücke an → Stücke anderer Rubriken mit Octavo-Datei dazu (src/core/choir-octavo.js).
    // Dedup gegen die Basis-Liste über die Work-ID; der Tag-Filter des Feldes gilt auch für sie.
    const slotCategories = (categories && categories.length > 0 ? categories : [category]).map(c => String(c || '').toLowerCase());
    if (category !== 'all' && slotCategories.includes('choir')) {
        // Je Dialog fragen viele Felder danach — einmal rechnen, solange dieselben Listen geladen sind.
        const oc = _octavoChoirCache;
        if (!oc || oc.works !== worksData || oc.files !== filesData || oc.n !== (filesData || []).length) {
            _octavoChoirCache = {
                works: worksData, files: filesData, n: (filesData || []).length,
                ids: octavoChoirWorkIds({
                    works: worksData, files: filesData, fileTypes: fileTypesData, categories: categoryData,
                    workId: w => getPk(w, 'WorksID'), workCategory: w => getField(w, 'CategoryID'),
                }),
            };
        }
        const extra = _octavoChoirCache.ids;
        if (extra.size) {
            const seen = new Set(base.map(w => String(getPk(w, 'WorksID'))));
            for (const id of extra) {
                if (seen.has(id)) continue;
                const w = _worksById?.get(id) ?? (worksData || []).find(x => String(getPk(x, 'WorksID')) === id);
                if (w && matchesTag(w)) { base.push(w); seen.add(id); }
            }
        }
    }

    // Zusätzlich: Werke aus *allen* Kategorien einladen, die den includeByTag-Tag
    // tragen (z.B. ein Choir-Stück mit Tag "Communion" erscheint im Communion-Slot).
    // Dedup gegen die Basis-Liste über die Work-ID.
    if (includeByTag) {
        const seen = new Set(base.map(w => getPk(w, 'WorksID')));
        for (const w of (worksData || [])) {
            const wid = getPk(w, 'WorksID');
            if (!wid || seen.has(wid)) continue;
            if (workHasTagName(w, includeByTag)) {
                base.push(w);
                seen.add(wid);
            }
        }
    }

    // Zusätzlich: Werke einladen, die ALLE genannten Tags tragen (AND-Logik).
    // Beispiel: includeByTagsAll: ["wedding","closing hymn"] → nur Werke mit
    // beiden Tags. Dedup gegen Basis-Liste über Work-ID.
    if (includeByTagsAll && includeByTagsAll.length > 0) {
        const seen = new Set(base.map(w => getPk(w, 'WorksID')));
        for (const w of (worksData || [])) {
            const wid = getPk(w, 'WorksID');
            if (!wid || seen.has(wid)) continue;
            if (includeByTagsAll.every(t => workHasTagName(w, t))) {
                base.push(w);
                seen.add(wid);
            }
        }
    }

    // Nur bei Suche (22.10.2026): Werke dieser Rubriken OHNE den Tag dazuladen (z.B. alle Hymn Tunes
    // im Wedding/Funeral-Communion). Sie stehen als data-search-only in der Liste und erscheinen
    // erst, wenn man tippt (SearchableSelect) — die Vorauswahl bleibt die getaggten Stücke.
    let searchOnlyIds = null;
    const searchAllCats = Array.isArray(field.overrides?.searchAllCategories) ? field.overrides.searchAllCategories : null;
    if (searchAllCats && searchAllCats.length) {
        const seen = new Set(base.map(w => getPk(w, 'WorksID')));
        const extra = new Set();
        for (const c of searchAllCats) {
            for (const catId of getCategoryIds(c)) {
                for (const w of (_worksByCategory.get(catId) || [])) {
                    const wid = getPk(w, 'WorksID');
                    if (!wid || seen.has(wid)) continue;
                    base.push(w); seen.add(wid); extra.add(String(wid));
                }
            }
        }
        searchOnlyIds = extra;
    }

    // Schola: gregorianische Proprien (Kategorie „Gregorian Chant") des AKTUELLEN Anlasses als
    // zusätzliche Optionen einladen — nur wenn die Messe eine Schola hat und der Slot dafür
    // konfiguriert ist (overrides.scholaChantTag = Introit|Gradual|Alleluia|Offertory|Communion).
    // Occasion-Narrowing steckt schon drin: es werden nur Kinder aus `_occasionWorkIds` gezogen.
    // Mehrere Tags je Slot möglich (kommasepariert), z.B. „Gradual,Communion".
    const wantTags = String(field.overrides?.scholaChantTag || '')
        .split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
    if (wantTags.length && _serviceHasSchola && _occasionWorkIds) {
        // Die Gesaenge liegen in den Proprien-Rubriken unter Liturgy (Introit, Gradual,
        // Alleluia (Gregorian), Offertory, Communion) — siehe gregorianCategoryIds.
        const gregCats = new Set(gregorianCategoryIds(categoryData));
        const seen = new Set(base.map(w => getPk(w, 'WorksID')));
        const added = [];
        for (const w of (worksData || [])) {
            const wid = getPk(w, 'WorksID');
            if (!wid || seen.has(wid)) continue;
            if (!gregCats.has(String(getField(w, 'CategoryID')))) continue;
            if (!_occasionWorkIds.has(String(wid))) continue;
            if (!wantTags.includes(String(getField(w, 'Tags') || '').trim().toLowerCase())) continue;
            base.push(w);
            seen.add(wid);
            added.push(w);
        }
        // Schola-Slot exklusiv (z.B. Introit): nur gregorianische Chants zeigen — vereinfacht
        // die Auswahl. Nur greifen, wenn es welche gibt; die aktuelle Auswahl bleibt erhalten.
        if (field.overrides?.scholaExclusive && added.length) {
            const dbKey = field.overrides?.dbKey || (field.registryKey && MUSIC_FIELD_REGISTRY[field.registryKey]?.dbKey) || field.dbKey;
            const currentVal = dbKey && fullServiceRecord ? String(getField(fullServiceRecord, dbKey) || '') : '';
            base = base.filter(w => gregCats.has(String(getField(w, 'CategoryID')))
                || (currentVal && String(getPk(w, 'WorksID')) === currentVal));
        }
    }

    // Psalm / Gospel Acclamation: KEIN hartes Eingrenzen mehr auf den Anlass — wie bei Communion
    // markiert die Sonntags-Vorauswahl (data-occ, s. populateMusicSelects) die zugeordneten Stuecke;
    // sobald man tippt, sucht das Feld in der ganzen Kategorie (unabhaengig von Lesejahr/Sonntag).

    // Slot auf EINEN Sammelband begrenzen (z.B. Psalm im Schulgottesdienst → nur die
    // „Lectionary Psalms"). Das Layout nennt nur den AppConfig-Schlüssel, die Einstellung nennt
    // den Band: so ist der Band austauschbar, ohne ein Layout anzufassen, und der Filter bleibt
    // generisch für jeden Slot, der ihn setzt.
    const collSettingKey = field.overrides?.collectionSetting || '';
    if (collSettingKey) {
        const collId = String(configService.get(collSettingKey, '') || '').trim();
        if (collId) {
            const dbKey = field.overrides?.dbKey || (field.registryKey && MUSIC_FIELD_REGISTRY[field.registryKey]?.dbKey) || field.dbKey;
            const currentVal = dbKey && fullServiceRecord ? String(getField(fullServiceRecord, dbKey) || '') : '';
            const inCollection = (w) => {
                const wid = String(getPk(w, 'WorksID'));
                return wid === collId || String(getField(w, 'ParentWorkID') || '') === collId;
            };
            // Nur greifen, wenn der Band überhaupt etwas beisteuert — ein leeres Dropdown wäre
            // schlimmer als eine zu lange Liste (falscher Band eingestellt, Band gelöscht …).
            if (base.some(inCollection)) {
                base = base.filter(w => inCollection(w)
                    || (currentVal && String(getPk(w, 'WorksID')) === currentVal));   // Auswahl nie verlieren
            } else {
                logger.warn('[MusicSelect] Sammelband aus', collSettingKey, '=', collId, 'liefert keine Werke — Filter übersprungen');
            }
        }
    }

    // Schulgottesdienst (OLQA): Lied-Slots nur aus dem Standard-Gesangbuch (AppConfig school_hymnal)
    // plus Stücke mit dem Anlass „School Service" (LITYEAR/SCHOOL → _occasionWorkIds dieses Dienstes).
    const hymnalSettingKey = field.overrides?.hymnalSetting || '';
    if (hymnalSettingKey) {
        const hid = String(configService.get(hymnalSettingKey, '') || '').trim();
        if (hid) {
            const dbKey = field.overrides?.dbKey || (field.registryKey && MUSIC_FIELD_REGISTRY[field.registryKey]?.dbKey) || field.dbKey;
            const currentVal = dbKey && fullServiceRecord ? String(getField(fullServiceRecord, dbKey) || '') : '';
            const ok = (w) => String(getField(w, 'HymnalsID') || '') === hid
                || (_occasionWorkIds && _occasionWorkIds.has(String(getPk(w, 'WorksID'))));
            if (base.some(ok)) {
                base = base.filter(w => ok(w) || (currentVal && String(getPk(w, 'WorksID')) === currentVal));   // Auswahl nie verlieren
            } else {
                logger.warn('[MusicSelect] Gesangbuch aus', hymnalSettingKey, '=', hid, 'liefert keine Werke — Filter übersprungen');
            }
        }
    }

    // Feste Stückliste (overrides.onlyWorks = [WorksID …], seit 25.10.2026, z. B. Funeral Opening/Offertory/
    // Communion): genau diese Stücke in dieser Reihenfolge, auch beim Tippen nichts anderes.
    // Die aktuelle Auswahl bleibt immer (ältere Beerdigungen behalten ihr Stück).
    if (Array.isArray(field.overrides?.onlyWorks) && field.overrides.onlyWorks.length) {
        const dbKey = field.overrides?.dbKey || (field.registryKey && MUSIC_FIELD_REGISTRY[field.registryKey]?.dbKey) || field.dbKey;
        const currentVal = dbKey && fullServiceRecord ? String(getField(fullServiceRecord, dbKey) || '') : '';
        const ids = field.overrides.onlyWorks.map(String);
        if (currentVal && !ids.includes(currentVal)) ids.push(currentVal);
        const byId = new Map((worksData || []).map(w => [String(getPk(w, 'WorksID')), w]));
        base = ids.map(id => byId.get(id)).filter(Boolean);
        searchOnlyIds = null;
    }

    // Phase 4 (geändert): Master-Einträge werden NICHT mehr ausgeblendet. Auch ein "reiner Master"
    // (Top-Level, hat Editionen, kein eigenes Hymnal) bleibt buchbar/sichtbar — er trägt teils echten
    // Inhalt und ist teils selbst in Diensten gebucht. Im Dropdown erscheint die Master-Gruppe als
    // Tabelle mit ALLEN Einträgen; der Master selbst wird beim Rendern mit ⭐ markiert (mkOpt).
    if (!_masterWorkIds) _resetLookupIndexes();

    // Messteile (OLQA): Felder Kyrie/Gloria/Holy/Mystery/Amen/Lamb of God zeigen nur Stuecke mit
    // passender Rolle (Works.MassPart, sonst aus dem Titel geraten — mass-parts.js). Die aktuelle
    // Auswahl bleibt immer. Rubriken/Werke ohne erkennbaren Messteil fallen aus diesen Feldern.
    const allowedParts = field.registryKey && PARTS_FOR_FIELD[field.registryKey];
    if (allowedParts) {
        const dbKey = field.overrides?.dbKey || MUSIC_FIELD_REGISTRY[field.registryKey]?.dbKey || field.dbKey;
        const currentVal = dbKey && fullServiceRecord ? String(getField(fullServiceRecord, dbKey) || '') : '';
        base = base.filter(w => {
            if (currentVal && String(getPk(w, 'WorksID')) === currentVal) return true;
            const part = getField(w, 'MassPart') || guessMassPart(getField(w, 'Title'));
            return !!part && allowedParts.includes(part);
        });
    }

    if (searchOnlyIds) base._searchOnly = searchOnlyIds;   // spätere base.filter(...) verlieren die Eigenschaft sonst
    return base;
}

// ============================================================
// MIGRATION
// ============================================================

/**
 * One-time migration: convert old options (showDownloadAll, showEmailButton)
 * into behavior entries and clean up stale options.
 */
export function migrateLayoutBehaviors(layout) {
    if (!layout.behaviors) layout.behaviors = [];
    const opts = layout.options || {};
    const bNames = layout.behaviors.map(b => typeof b === 'string' ? b : b.name);

    // Only migrate if the old option key actually exists in the JSON
    if ('showDownloadAll' in opts && opts.showDownloadAll && !bNames.includes('download-all')) {
        layout.behaviors.push({ name: 'download-all', position: 'footer' });
    }
    if ('showEmailButton' in opts && opts.showEmailButton && !bNames.includes('cantor-email')) {
        layout.behaviors.push({ name: 'cantor-email', position: 'footer' });
    }
    if ('showMassSettingButton' in opts && opts.showMassSettingButton && !bNames.includes('mass-setting-loader')) {
        layout.behaviors.push({ name: 'mass-setting-loader', position: 'header' });
    }

    // Clean up old options so they don't trigger migration again
    delete opts.showDownloadAll;
    delete opts.showEmailButton;
    delete opts.showMassSettingButton;
    delete opts.emailHandler;

    // Migrate hasXxx flags → archive behaviors (archive layouts)
    if (layout.mode === 'archive') {
        const bSet = new Set(layout.behaviors.map(b => typeof b === 'string' ? b : b.name));
        if (layout.hasTags && !bSet.has('archive-tags')) layout.behaviors.push({ name: 'archive-tags' });
        if (layout.hasLinks && !bSet.has('archive-links')) layout.behaviors.push({ name: 'archive-links' });
        if (layout.allowedFileTypes?.length > 0 && !bSet.has('archive-documents')) layout.behaviors.push({ name: 'archive-documents' });
        // Nachträgliches Umwandeln Einzel-Werk → Sammelband (Button im Edit-Modus, nur wenn sinnvoll).
        if (!bSet.has('archive-promote-collection')) layout.behaviors.push({ name: 'archive-promote-collection' });
    }
}

// ============================================================
// HTML GENERATION
// ============================================================

// ============================================================
// OLQA-WOCHENENDE: Messe-Leiste links im Plan-Fenster. Der Plan liegt am Master (So 10:15) und gilt
// fuer alle Messen. „Offertory" ist EIN Feld (Dienste.Offertory): der Master traegt den Hymn Tune, eine
// Chor-Messe ihr Chorstueck als eigenen Eintrag (seit 29.09.2026; das Feld „Offertory – Choir" /
// Dienste.`Choir Anthem` ist seit 18.10.2026 weg, auch an Wochentagen).
// ============================================================
/** Prelude-Konzert + Messe (Christmette): Leiste wie am Wochenende; ein Klick öffnet das andere Fenster. */
function linkedNavHtml(lk) {
    return `
        <style>
            .wk-layout { display: flex; gap: 14px; align-items: flex-start; }
            .wk-main { flex: 1; min-width: 0; }
            .lk-nav { flex: 0 0 150px; position: sticky; top: 0; display: flex; flex-direction: column; gap: 4px;
                      padding: 8px; border-radius: 10px; background: var(--color-surface-alt, #f8fafc); border: 1px solid var(--color-border, #e2e8f0); }
            .lk-nav-title { font-size: .72rem; text-transform: uppercase; letter-spacing: .05em; color: #64748b; padding: 2px 6px 4px; }
            .lk-day { font-size: .7rem; text-transform: uppercase; letter-spacing: .05em; color: #94a3b8; padding: 6px 6px 0; }
            .lk-item { display: flex; flex-direction: column; align-items: flex-start; gap: 1px; width: 100%; text-align: left;
                       padding: 7px 9px; border-radius: 8px; border: 1px solid transparent; background: transparent; cursor: pointer; font: inherit; }
            .lk-item:hover { background: rgba(99, 102, 241, .08); }
            .lk-item.active { background: #fff; border-color: #6366f1; box-shadow: 0 1px 3px rgba(0,0,0,.08); cursor: default; }
            .lk-time { font-weight: 600; font-size: .9rem; }
            .lk-kind { font-size: .72rem; color: #7c3aed; font-weight: 600; }
        </style>
        <aside class="lk-nav" aria-label="Services of this feast">
            <div class="lk-nav-title">${new Set(lk.items.map(i => i.datum)).size > 1 ? 'Services' : 'This evening'}</div>
            ${lk.items.map((it, i) => `
                ${new Set(lk.items.map(x => x.datum)).size > 1 && it.datum && it.datum !== lk.items[i - 1]?.datum ? `<div class="lk-day">${escapeAttr(weekdayName(it.datum))}</div>` : ''}
                <button type="button" class="lk-item${String(it.id) === String(lk.selectedId) ? ' active' : ''}" data-lk-svc="${escapeAttr(String(it.id))}">
                    <span class="lk-time">${escapeAttr(formatTime(it.uhrzeit))}</span>
                    <span class="lk-kind">${it.kind === 'concert' ? 'Prelude Concert' : 'Mass'}</span>
                </button>`).join('')}
        </aside>`;
}

function weekendNavHtml(wk) {
    const day = (iso) => weekdayName(iso);
    return `
        <style>
            .wk-layout { display: flex; gap: 14px; align-items: flex-start; }
            .wk-main { flex: 1; min-width: 0; }
            .wk-nav { flex: 0 0 150px; position: sticky; top: 0; display: flex; flex-direction: column; gap: 4px;
                      padding: 8px; border-radius: 10px; background: var(--color-surface-alt, #f8fafc); border: 1px solid var(--color-border, #e2e8f0); }
            .wk-nav-title { font-size: .72rem; text-transform: uppercase; letter-spacing: .05em; color: #64748b; padding: 2px 6px 4px; }
            .wk-mass { display: flex; flex-direction: column; align-items: flex-start; gap: 1px; width: 100%; text-align: left;
                       padding: 7px 9px; border-radius: 8px; border: 1px solid transparent; background: transparent; cursor: pointer; font: inherit; }
            .wk-mass:hover { background: rgba(99, 102, 241, .08); }
            .wk-mass.active { background: #fff; border-color: #6366f1; box-shadow: 0 1px 3px rgba(0,0,0,.08); }
            .wk-mass-time { font-weight: 600; font-size: .9rem; }
            .wk-mass-choir { font-size: .72rem; color: #7c3aed; font-weight: 600; }
            .wk-mass-master { font-size: .68rem; color: #eab308; font-weight: 700; text-transform: uppercase; letter-spacing: .05em; }
            /* Eigener Eintrag dieser Messe (nicht vom Master): gelbes Schildchen am Feld, Klick = wieder Master */
            .dynamic-layout-dialog .wk-own-tag { margin-left: 6px; padding: 0 7px; border-radius: 999px; background: #fef3c7; color: #a16207;
                font-size: 10px; font-weight: 600; text-transform: none; letter-spacing: 0; white-space: nowrap; }
            .dynamic-layout-dialog .wk-own-tag.can-reset { cursor: pointer; }
            .dynamic-layout-dialog .wk-own-tag.can-reset:hover { background: #fde68a; }
            /* „Hymn Tune" / „Choir" unter dem Offertory: gelb an der Stelle der Feld-Hinweise */
            .dynamic-layout-dialog .wk-off-hint { position: absolute; left: 0; bottom: 0; transform: translateY(100%); font-size: 10px;
                line-height: 1; color: #eab308; padding-top: 2px; z-index: 1; white-space: nowrap; font-weight: 600; }
            .choir-sugg-sidebar.wk-no-choir > * { display: none !important; }
            /* Messe ohne Chor: Platzhalter-Spalte nie eingeklappt — volle Breite wie ausgeklappt */
            .dynamic-layout-dialog.wk-nochoir.wk-nochoir:has(.main-content-grid.cols-2) { width: min(2400px, calc(100vw - 24px)) !important; }
            .dynamic-layout-dialog.wk-nochoir .main-content-grid.cols-2.choir-collapsed { grid-template-columns: 2.5fr 1.25fr 1.8fr !important; }
            .dynamic-layout-dialog.wk-nochoir .main-content-grid.choir-collapsed .choir-sugg-sidebar { padding: 14px 16px !important; }
            .choir-sugg-sidebar.wk-no-choir::before { content: "Choir suggestions appear only for Masses with choir."; display: block;
                color: #64748b; font-size: .9rem; padding: 18px 6px; text-align: center; }
        </style>
        <aside class="wk-nav" aria-label="Masses of this weekend">
            <div class="wk-nav-title">Masses</div>
            ${wk.masses.map((m, i) => `
                <button type="button" class="wk-mass" data-wk-mass="${escapeAttr(String(m.id))}">
                    <span class="wk-mass-time">${day(m.datum)} ${escapeAttr(formatTime(m.uhrzeit))}</span>
                    ${i === 0 ? '<span class="wk-mass-master" title="Entries here apply to all Masses of the weekend — unless a Mass has its own entry">Master</span>' : ''}
                    ${m.hasChoir ? wkGroupBadge(m.id) : ''}
                </button>`).join('')}
        </aside>`;
}

/**
 * „Choir Anthem (after Communion)" (OLQA, nicht woechentlich): Feld bleibt verborgen, bis es gefuellt ist
 * oder per „+ Choir Anthem after Communion" eingeblendet wird. Nur bei Messen mit Chor (dlg._pcaApply).
 */
function initPostCommunion(dlg) {
    const el = dlg.querySelector('[data-field="PostCommunionAnthem"]');
    dlg._pcaApply = null;
    if (!el) return;
    const sel = el.querySelector('select');
    let revealed = !!sel?.value;
    let btn = dlg.querySelector('.pca-add');
    if (!btn) {
        btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'pca-add';
        btn.textContent = '+ Choir Anthem after Communion';
        btn.style.cssText = 'align-self:flex-start;margin:-2px 0 6px;padding:2px 10px;border-radius:999px;border:1px dashed #a78bfa;background:transparent;color:#7c3aed;font-size:12px;cursor:pointer;';
        el.insertAdjacentElement('beforebegin', btn);
    }
    let hasChoir = true;
    const apply = (choir = hasChoir) => {
        hasChoir = choir;
        el.style.display = hasChoir && revealed ? '' : 'none';
        btn.style.display = hasChoir && !revealed ? '' : 'none';
    };
    btn.onclick = () => { revealed = true; apply(); el.querySelector('input')?.focus(); };
    dlg._pcaApply = apply;
    dlg._pcaReset = () => { revealed = !!sel?.value; };   // Messe-Wechsel: eingeblendet nur, wenn gefuellt
    apply(true);
}

// ------------------------------------------------------------
// OLQA-Wochenende — Master + eigene Eintraege: Der Master (erste Messe, Sa 5pm) gilt fuer ALLE Messen.
// Traegt eine Messe in einem Slot einen EIGENEN Wert (Dienste-Spalte der Messe selbst), gilt der nur
// dort — und der Master ueberschreibt ihn nie (er schreibt nur in seine eigene Zeile). Wer an einer
// anderen Messe etwas aendert, aendert nur diese Messe. Chorstuecke gehoeren immer der Chor-Messe.
// 0 in der eigenen Zeile = „hier bewusst leer" (Kreuz gedrueckt, obwohl der Master etwas hat): die Messe
// erbt dann NICHT vom Master (Nutzerwunsch 10.10.2026, vorher sprang sofort der Master-Wert wieder rein).
// Gleiche Regel serverseitig: appSlotClearedHere (api/app-scores-lib.php), wkEffectiveRecord (ServiceMailHelper).
// Schutz (10.10.2026, nach Datenverlust an der Messe 8.11. 12:00): Ein eigener Eintrag wird nur aufgehoben (0/null),
// wenn der Nutzer das Feld selbst angefasst hat (dlg._wkDirty, change-Ereignis oder dlg._wkTouch). Ein Feld, das nur
// durch ein Neu-Befuellen der Auswahl (populateMusicSelects aus dem Master-Datensatz) anders aussieht, bleibt
// unangetastet — und nach jedem Neu-Befuellen zeigt _wkRefresh wieder die gewaehlte Messe.
// ------------------------------------------------------------
const WK_OWN_ONLY_KEYS = new Set(['PostCommunionAnthem']);
// Children's / OCIA Dismissal gibt es nur in der 8:30-Messe (OLQA): nur dort sichtbar und dort gespeichert.
const DISMISSAL_TIME = '08:30';
const DISMISSAL_KEYS = { ChildrenDismissalWorkID: 'ChildrenDismissal', OCIADismissalWorkID: 'OCIADismissal' };
function applyDismissalVisibility(dlg, time) {
    const show = String(time || '').slice(0, 5) === DISMISSAL_TIME;
    dlg.querySelectorAll('.music-field-row[data-field-type="dismissal"]').forEach(row => {
        if (show) { if (row.dataset.dismissHidden) { row.style.display = ''; delete row.dataset.dismissHidden; } }
        else if (row.style.display !== 'none') { row.style.display = 'none'; row.dataset.dismissHidden = '1'; }
    });
}

function wkMusicFields(layout) {
    const out = [];
    for (const section of (layout?.sections || [])) {
        for (const f of (section.fields || [])) {
            if (f.type !== 'music-select') continue;
            const reg = f.registryKey ? MUSIC_FIELD_REGISTRY[f.registryKey] : null;
            out.push({ id: f.id, dbKey: f.dbKey || reg?.dbKey || f.id });
        }
    }
    return out;
}

/** Dienste-Zeile einer Messe (Master = das offene fullServiceRecord). */
function wkRecord(id) {
    if (String(id) === String(currentService?.id)) return fullServiceRecord || {};
    const r = (dataService.get('Dienste') || []).find(d => String(d.id ?? d.fields?.DiensteID ?? d.DiensteID) === String(id));
    return r ? (r.fields ? { ...r.fields, id: r.id } : r) : {};
}

/** Musikfelder fuer die gewaehlte Messe: eigener Eintrag, sonst der des Masters (+ gelbes Schildchen). */
function wkShowMass(dlg, prefix, layout, m) {
    const wk = dlg._wk;
    if (!wk) return;
    // Zuordnung Select-ID → dbKey fuer das Dirty-Tracking (initWeekendNav bekommt nicht immer das Layout)
    if (!dlg._wkKeyById?.size) dlg._wkKeyById = new Map(wkMusicFields(layout).map(f => [`${prefix}Details${f.id}`, f.dbKey]));
    const isMaster = String(m.id) === wk.masterId;
    const master = fullServiceRecord || {};
    const own = wkRecord(m.id);
    // Chorstueck des Wochenendes (von den Chor-Messen) — fuer Messen ohne Chor/PDFs
    const choirVal = (k) => {
        for (const x of wk.masses) {
            if (!x.hasChoir) continue;
            const v = getField(String(x.id) === wk.masterId ? master : wkRecord(x.id), k);
            if (v) return v;
        }
        return null;
    };
    // Uebersichts-PDF liest den Master-Datensatz (ctx.record): Chorstueck des Wochenendes spiegeln
    if (!(wk.masses.find(x => String(x.id) === wk.masterId)?.hasChoir)) {
        for (const k of WK_OWN_ONLY_KEYS) master[k] = choirVal(k);
    }
    wk.shown = {};
    dlg.querySelectorAll('.wk-own-tag').forEach(t => t.remove());
    for (const f of wkMusicFields(layout)) {
        const sel = document.getElementById(`${prefix}Details${f.id}`);
        if (!sel) continue;
        let v, overridden = false;
        if (WK_OWN_ONLY_KEYS.has(f.dbKey)) {
            v = m.hasChoir ? getField(own, f.dbKey) : choirVal(f.dbKey);
        } else if (isMaster) {
            v = getField(master, f.dbKey);
        } else {
            const ov = getField(own, f.dbKey);
            const mv = getField(master, f.dbKey);
            const clearedHere = ov === 0 || ov === '0';          // bewusst leer, nicht erben
            v = clearedHere ? '' : (ov || mv);
            overridden = clearedHere ? !!mv : (!!ov && String(ov) !== String(mv || ''));
        }
        const val = v ? String(v) : '';
        if (val && ![...sel.options].some(o => o.value === val)) {
            const w = _worksById?.get(val);
            sel.add(new Option(w ? createWorkLabel(w, 'all') : `Work #${val} (deleted)`, val));
        }
        sel.value = val;
        searchableInstances[f.id]?.refresh?.();
        wk.shown[f.dbKey] = val;
        if (!overridden) continue;
        const lbl = dlg.querySelector(`.music-field-row[data-field="${CSS.escape(f.id)}"] .field-label`);
        if (!lbl) continue;
        const tag = document.createElement('span');
        tag.className = 'wk-own-tag' + (isViewOnly ? '' : ' can-reset');
        const emptyHere = val === '';
        tag.textContent = (emptyHere ? 'empty here' : 'only this Mass') + (isViewOnly ? '' : ' ×');
        tag.title = emptyHere
            ? (isViewOnly ? 'Deliberately empty in this Mass (the Master entry is not used)' : 'Deliberately empty in this Mass — the Master entry is not used. Click to use the Master entry again.')
            : (isViewOnly ? 'Own entry for this Mass (differs from the Master)' : 'Own entry for this Mass — the Master does not overwrite it. Click to use the Master entry again.');
        if (!isViewOnly) tag.onclick = (e) => { e.preventDefault(); e.stopPropagation(); dlg._wkResetOwn?.(f.dbKey); };
        lbl.appendChild(tag);
    }
    // Dismissals: Wert der gewaehlten Messe selbst (nur die 8:30 hat welche)
    dlg.querySelectorAll('.music-field-row[data-field-type="dismissal"] select[data-db-key]').forEach(sel => {
        const k = sel.dataset.dbKey;
        const v = String(getField(own, k) || '');
        sel.value = [...sel.options].some(o => o.value === v) ? v : '';
        searchableInstances[sel.closest('[data-field]')?.dataset.field]?.refresh?.();
        wk.shown[k] = sel.value;
    });
    // „Hymn Tune"/„Choir"-Hinweis nur bei leerem Feld
    dlg.querySelectorAll('.wk-off-hint').forEach(h => {
        const s = h.closest('.music-field-row')?.querySelector('select');
        h.style.display = s?.value ? 'none' : '';
    });
    dlg._pcaReset?.();
}

/**
 * Save-Split: Musik einer Nicht-Master-Messe und Chorstuecke gehen an DIESE Messe (nur geaenderte Slots;
 * gleich dem Master = kein eigener Eintrag mehr, geleert = 0 „hier bewusst leer"). Entfernt sie aus `fields` (→ Master).
 */
function wkSplitFields(layout, fields, dirty = null) {
    const dlg = document.getElementById(DIALOG_ID);
    const wk = dlg?._wk;
    if (!wk || dlg.dataset.weekendNav !== '1') return null;
    const cur = wk.masses.find(m => String(m.id) === dlg.dataset.wkMassId);
    if (!cur) return null;
    const isMaster = String(cur.id) === wk.masterId;
    const own = {};
    const seen = new Set();
    for (const f of wkMusicFields(layout)) {
        const k = f.dbKey;
        if (seen.has(k) || !(k in fields)) continue;
        seen.add(k);
        const v = fields[k];
        const changed = String(v ?? '') !== String(wk.shown?.[k] ?? '');
        if (WK_OWN_ONLY_KEYS.has(k)) {
            delete fields[k];
            if (cur.hasChoir && changed) own[k] = v;
            continue;
        }
        if (isMaster) continue;
        delete fields[k];
        if (!changed) continue;
        const mv = getField(fullServiceRecord, k);
        // Geleert, obwohl der Master etwas hat → 0 = hier bewusst leer (sonst erbte die Messe sofort wieder).
        // Aufheben (0/null) nur, wenn der Nutzer das Feld angefasst hat (dirty) — nie durch Neu-Befuellen.
        if (!v) { if (dirty && !dirty.has(k)) continue; own[k] = mv ? 0 : null; }
        else if (String(v) !== String(mv ?? '')) own[k] = v;
        else { if (dirty && !dirty.has(k)) continue; own[k] = null; }
    }
    // Dismissals nie an den Master; nur an die gewaehlte Messe, wenn es die 8:30 ist
    for (const [wkKey, flagKey] of Object.entries(DISMISSAL_KEYS)) {
        if (!(wkKey in fields)) continue;
        const v = fields[wkKey];
        delete fields[wkKey]; delete fields[flagKey];
        if (cur.uhrzeit !== DISMISSAL_TIME || String(v ?? '') === String(wk.shown?.[wkKey] ?? '')) continue;
        own[wkKey] = v || null;
        own[flagKey] = !!v;
    }
    return Object.keys(own).length ? { id: String(cur.id), fields: own } : null;
}

/** Eigene Eintraege einer Wochenend-Messe speichern (inkl. Probenplaner fuer Chorstuecke). */
async function wkSaveOwn(own) {
    const base = wkRecord(own.id);
    const plan = collectAutofillCandidates(own.fields, base);
    const res = await fetch(`/api/db-proxy.php?table=Dienste&id=${own.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fields: own.fields })
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    dataService.updateLocalRecord('Dienste', own.id, own.fields);
    if (String(own.id) === String(currentService?.id)) Object.assign(fullServiceRecord, own.fields);
    scheduleRehearsalAutofill(plan, own.id);
}

/** Messe in der Leiste waehlen: Kopf (Datum/Uhrzeit), Musikfelder dieser Messe, das eine Offertory-Feld. */
function initWeekendNav(dlg, prefix, wk, layout = null) {
    initPostCommunion(dlg);
    // Dismissals nur bei 8:30 (ohne Messe-Leiste: Uhrzeit des Dienstes selbst)
    if (!wk && Number(currentService?.typCode) === 1) applyDismissalVisibility(dlg, currentService?.uhrzeit);
    if (!wk) { delete dlg.dataset.weekendNav; delete dlg.dataset.wkMassId; dlg._wkSetChoir = null; dlg._wk = null; dlg._wkRefresh = null; dlg._wkResetOwn = null; dlg.classList.remove('wk-nochoir'); return; }
    dlg.dataset.weekendNav = '1';
    dlg._wk = { masses: wk.masses, masterId: String(currentService?.id ?? wk.masses[0]?.id), shown: {} };
    // Vom Nutzer beruehrte Musikfelder (dbKeys) der gewaehlten Messe — nur sie duerfen beim Speichern den
    // eigenen Eintrag aufheben (wkSplitFields). Leert sich beim Messe-Wechsel.
    dlg._wkDirty = new Set();
    dlg._wkKeyById = new Map(layout ? wkMusicFields(layout).map(f => [`${prefix}Details${f.id}`, f.dbKey]) : []);
    if (!dlg._wkDirtyHooked) {
        dlg._wkDirtyHooked = true;
        // Capture-Phase: muss VOR dem onchange des Feldes laufen, das den Speicher-Job (mit Dirty-Schnappschuss) anlegt
        dlg.addEventListener('change', (e) => { const k = dlg._wkKeyById?.get(e.target?.id); if (k) dlg._wkDirty?.add(k); }, true);
    }
    /** Programmatisch gesetzte Felder (Load Mass Setting …) als beruehrt markieren; ohne Argument alle. */
    dlg._wkTouch = (keys) => { for (const k of (keys || [...(dlg._wkKeyById?.values() || [])])) dlg._wkDirty?.add(k); };
    const offHymn = dlg.querySelector('[data-field="HymnOffertory"]');
    const setLabel = (el, hint) => {
        const lbl = el?.querySelector('label, .field-label');
        if (lbl && !lbl.dataset.wkOrig) lbl.dataset.wkOrig = lbl.textContent;
        if (lbl) lbl.textContent = 'Offertory';
        let h = el?.querySelector('.wk-off-hint');
        if (el && !h) { h = document.createElement('div'); h.className = 'wk-off-hint'; (el.querySelector('.music-field-row') || el).appendChild(h); }
        if (h) h.textContent = hint;
        // Nur solange das Feld leer ist — mit gewaehltem Stueck verschwindet der Hinweis
        const sel = el?.querySelector('select');
        const sync = () => { if (h) h.style.display = sel?.value ? 'none' : ''; };
        if (sel && !sel.dataset.wkHintHooked) { sel.dataset.wkHintHooked = '1'; sel.addEventListener('change', sync); }
        sync();
    };
    const select = (id) => {
        const m = wk.masses.find(x => String(x.id) === String(id)) || wk.masses[0];
        if (dlg.dataset.wkMassId !== String(m.id)) dlg._wkDirty = new Set();   // andere Messe: nichts beruehrt
        dlg.dataset.wkMassId = String(m.id);                 // Chor/Warm-up im Kopf gehoeren zu DIESER Messe
        dlg.classList.toggle('wk-nochoir', !m.hasChoir);
        dlg._choirMsSelect?.(m.id);
        dlg.querySelectorAll('[data-wk-mass]').forEach(b => b.classList.toggle('active', b.dataset.wkMass === String(m.id)));
        const datumEl = document.getElementById(`${prefix}DetailsDatum`);
        if (datumEl) datumEl.textContent = formatDateDisplay(m.datum);
        const timeEl = document.getElementById(`${prefix}DetailsTime`);
        if (timeEl) timeEl.textContent = formatTime(m.uhrzeit);
        // Ein Offertory-Feld fuer alle Messen: Hymn Tune oder Chorstueck
        if (offHymn) { offHymn.style.display = ''; setLabel(offHymn, m.hasChoir ? 'Hymn Tune or choir piece' : 'Hymn Tune'); }
        if (layout) { wkShowMass(dlg, prefix, layout, m); applyFieldWarnings(layout); }
        applyDismissalVisibility(dlg, m.uhrzeit);
        dlg._pcaApply?.(m.hasChoir);           // Chorstueck nach der Kommunion nur bei Chor-Messen
        // One-&-Done-Einladung nur bei der Messe, an der der One-&-Done-Chor singt
        dlg.querySelectorAll('[data-behavior="oneanddone-invite"]').forEach(b => { b.style.display = m.oneAndDone ? '' : 'none'; });
    };
    // Nach dem Speichern: Anzeige/Schildchen der gewaehlten Messe neu (Master-Wert nach Reset etc.)
    dlg._wkRefresh = () => {
        const m = wk.masses.find(x => String(x.id) === dlg.dataset.wkMassId);
        if (m && layout) { wkShowMass(dlg, prefix, layout, m); applyFieldWarnings(layout); dlg._pcaApply?.(m.hasChoir); }
    };
    // „only this Mass ×": eigenen Eintrag loeschen → Messe erbt wieder vom Master
    dlg._wkResetOwn = async (dbKey) => {
        const sid = dlg.dataset.wkMassId;
        if (!sid || sid === dlg._wk.masterId) return;
        try {
            await wkSaveOwn({ id: sid, fields: { [dbKey]: null } });
            dlg._wkRefresh();
            notify.success('Uses the Master entry again');
        } catch (e) {
            logger.error('Weekend reset failed', e);
            notify.error('Could not reset the entry');
        }
    };
    dlg.querySelectorAll('[data-wk-mass]').forEach(b => b.addEventListener('click', () => select(b.dataset.wkMass)));
    // Chor einer Messe geaendert → Markierung in der Leiste + Offertory-Feld nachziehen
    dlg._wkSetChoir = (sid, hasChoir) => {
        const m = wk.masses.find(x => String(x.id) === String(sid));
        if (!m) return;
        m.hasChoir = hasChoir;
        const btn = dlg.querySelector(`[data-wk-mass="${CSS.escape(String(sid))}"]`);
        if (btn) {
            btn.querySelector('.wk-mass-choir')?.remove();
            if (hasChoir) btn.insertAdjacentHTML('beforeend', wkGroupBadge(sid));
        }
        if (dlg.dataset.wkMassId === String(sid)) select(sid);
    };
    select(wk.selectedId);
}

/** Markierung einer Messe in der Wochenend-Leiste: „🎵 Choir" bzw. „🎸 Ensemble". */
function wkGroupBadge(serviceId) {
    const noun = groupNoun(getChoirIdsForService(serviceId));
    return `<span class="wk-mass-choir">${noun === 'Ensemble' ? '🎸 Ensemble' : '🎵 Choir'}</span>`;
}

export function generateDialogHtml(layout, opts = {}) {
    // Archive mode: different HTML template, same render pipeline
    if (layout.mode === 'archive') {
        return generateArchiveDialogHtml(layout, opts);
    }

    const prefix = layout.prefix || 'dynamic';
    const title = layout.modalTitle || 'Service Details';
    const behaviorEntries = layout.behaviors || [];

    const hasBehavior = (name) => behaviorEntries.some(b => (typeof b === 'string' ? b : b.name) === name);

    // „Generate PDFs" automatisch neben „PDF for Musicians" einblenden (kein ModalBuilder-Edit nötig).
    // Mutiert layout.behaviors direkt, damit auch initBehaviors() den Button verdrahtet.
    if (hasBehavior('cantor-email') && !hasBehavior('generate-scores')) {
        behaviorEntries.push({ name: 'generate-scores', position: 'footer' });
        layout.behaviors = behaviorEntries;
    }

    const hasReadings = hasBehavior('readings-section');

    // Filter out sec_readings from main sections (it lives in the sidebar)
    const visibleSections = layout.sections.filter(s => s.id !== 'sec_readings');
    const sectionsHtml = visibleSections.map(sec => generateSectionHtml(sec, prefix, opts)).join('');
    // sec_readings.sidebarBesideFirst (Funeral, 25.10.2026): Readings nur neben dem ersten Abschnitt
    // (Music Selection), alle weiteren (Notes …) darunter über die ganze Breite
    const besideFirst = !!layout.sections.find(s => s.id === 'sec_readings')?.sidebarBesideFirst && visibleSections.length > 1;
    const firstSectionHtml = besideFirst ? generateSectionHtml(visibleSections[0], prefix, opts) : sectionsHtml;
    const belowSectionsHtml = besideFirst ? visibleSections.slice(1).map(sec => generateSectionHtml(sec, prefix, opts)).join('') : '';

    // Collect behaviors placed as inline fields in sections (respect visibleWhen)
    const inlineBehaviors = new Set();
    const hiddenInlineBehaviors = new Set();
    for (const sec of (layout.sections || [])) {
        for (const f of (sec.fields || [])) {
            if (f.type === 'behavior-button' && f.behaviorName) {
                if (isFieldVisible(f)) {
                    inlineBehaviors.add(f.behaviorName);
                } else {
                    hiddenInlineBehaviors.add(f.behaviorName);
                }
            }
        }
    }

    // Group behavior buttons by position (header / footer)
    // Skip readings-section button when sidebar is auto-rendered
    // Skip adminOnly buttons for non-admins
    const headerBtns = [];
    const footerLeftBtns = [];
    let headerInlineHtml = '';   // Chor-Auswahl + Warm-Up: steht in der Kopfzeile bei Datum/Uhrzeit
    const userIsAdmin = 'isAdmin' in opts ? opts.isAdmin : authService.isAdmin();

    for (const entry of behaviorEntries) {
        const name = typeof entry === 'string' ? entry : entry.name;
        if (inlineBehaviors.has(name)) continue;
        if (hiddenInlineBehaviors.has(name)) continue;
        if (hasReadings && name === 'readings-section') continue;
        if (!userIsAdmin && typeof entry === 'object' && entry.adminOnly) continue;
        const position = typeof entry === 'string'
            ? getDefaultBtnPosition(name)
            : (entry.position || getDefaultBtnPosition(name));
        const btnHtml = renderBehaviorButton(name, prefix, entry);
        if (!btnHtml) continue;

        if (position === 'header') {
            // Die Chor-Auswahl (die Warm-Up-Felder werden vom Behavior hineingesetzt) gehört
            // in die Kopfzeile NEBEN Datum/Uhrzeit — nicht zu den Action-Buttons.
            if (name === 'choir-multiselect') headerInlineHtml = btnHtml;
            else headerBtns.push(btnHtml);
        } else {
            footerLeftBtns.push(btnHtml);
        }
    }

    // Auto-generated HTML for special behaviors
    const readingsHtml = hasReadings ? generateReadingsHtml(prefix, layout, opts) : '';

    // Chorvorschläge als eigene Sidebar (Phase 2) — Placeholder, befüllt durch behaviorRegistry['choir-suggestions']
    const hasChoirSugg = hasBehavior('choir-suggestions');
    const choirSuggHtml = hasChoirSugg
        ? `<div class="choir-sugg-sidebar"><div class="choir-sugg" data-behavior="choir-suggestions"></div></div>`
        : '';
    const sidebarHtml = readingsHtml + choirSuggHtml;
    const sidebarCount = (hasReadings ? 1 : 0) + (hasChoirSugg ? 1 : 0);

    return `
        <div class="modal-hd">
            <div class="header-info">
                <span class="header-date" id="${prefix}DetailsDatum"></span>
                <span class="header-separator">&bull;</span>
                <span class="header-time" id="${prefix}DetailsTime"></span>
                ${headerInlineHtml ? `<span class="header-separator">&bull;</span>${headerInlineHtml}` : ''}
                <span class="header-location" id="${prefix}DetailsLocation" hidden
                      style="margin-left:10px;padding:2px 10px;border-radius:999px;background:#fef3c7;color:#92400e;font-size:12px;font-weight:600;white-space:nowrap;"></span>
            </div>
            <div class="header-actions-right">
                ${headerBtns.join('')}
                ${helpButtonHtml(layout.name, 'service')}
                <button type="button" class="close-btn" data-action="close">&times;</button>
            </div>
        </div>

        <div class="modal-bd">
            <div class="nr-banner">🔒 Not responsible — <strong>No Music provided</strong></div>
            ${opts.weekend ? `<div class="wk-layout">${weekendNavHtml(opts.weekend)}<div class="wk-main">` : ''}
            ${!opts.weekend && opts.linked ? `<div class="wk-layout">${linkedNavHtml(opts.linked)}<div class="wk-main">` : ''}
            ${sidebarCount > 0 ? `
                <div class="main-content-grid cols-${sidebarCount}">
                    <div class="main-content-music">${firstSectionHtml}</div>
                    ${sidebarHtml}
                </div>
                ${belowSectionsHtml ? `<div class="main-content-below">${belowSectionsHtml}</div>` : ''}
            ` : sectionsHtml}
            ${opts.weekend ? '</div></div>' : ''}
            ${!opts.weekend && opts.linked ? '</div></div>' : ''}
        </div>

        <div class="modal-ft">
            <div class="footer-actions-left">
                ${footerLeftBtns.join('')}
                ${!isBulletinUser() && (layout.name === 'mass' || layout.name === 'wedding' || layout.name === 'funeral' || layout.name === 'lauds' || layout.name === 'tenebrae' || layout.name === 'vesper' || hasBehavior('cantor-email')) ? `<button type="button" class="btn ghost" id="${prefix}OccFilesBtn" title="${(layout.name === 'wedding' || layout.name === 'funeral') ? 'Attachments / generated sheet music (downloads)' : 'Attachments — appear every year on this occasion'}">📎</button>` : ''}
                ${layout.name === 'wedding' ? `<button type="button" class="btn ghost" id="${prefix}NotRespBtn" title="Mark this service as &quot;not responsible&quot; (stays visible)">🔒 Not responsible</button>` : ''}
            </div>
            <div class="footer-actions-right">
                <button type="button" class="btn ghost" data-action="close">Cancel</button>
                <button type="button" class="btn primary" id="${prefix}DetailsSave">Save &amp; Close</button>
            </div>
        </div>
    `;
}

function generateReadingsHtml(prefix, layout, opts = {}) {
    // Render extra fields from sec_readings section (user-added via builder)
    const readingsSection = (layout?.sections || []).find(s => s.id === 'sec_readings') || {};
    const extraFields = readingsSection.fields || [];
    const extraFieldsHtml = extraFields.map(f => generateFieldHtml(f, prefix, opts)).join('');

    // hideLectionary (Vesper): Textstellen werden von Hand eingetragen → nur die eigenen
    // Felder aus sec_readings, ohne Lektionar-Felder, AI Overview und USCCB-Link.
    if (readingsSection.hideLectionary) {
        return `
        <div class="readings-sidebar">
            <div class="section-title">${escapeAttr(readingsSection.sidebarTitle || 'Readings')}</div>
            <div class="readings-column">${extraFieldsHtml}</div>
        </div>
    `;
    }

    // Layout-konfigurierbar: z.B. Schoolservice (immer freitags) hat nie 2nd Reading / Reading Number.
    // Lauds (Office) zeigt nur 1st/2nd Reading + Gospel → Psalm Text & Gospel Verse zusätzlich aus.
    const hide2nd = !!readingsSection.hideSecondReading;
    const hideReadingNum = !!readingsSection.hideReadingNumber;
    const hidePsalmText = !!readingsSection.hidePsalmText;
    const hideGospelVerse = !!readingsSection.hideGospelVerse;
    // AI Overview füllt den freigewordenen Platz (Basis erhöht, da das Notes-Feld halbiert wurde).
    const aiRows = 10 + (hide2nd ? 2 : 0) + (hideReadingNum ? 3 : 0) + (hidePsalmText ? 2 : 0) + (hideGospelVerse ? 2 : 0);

    const secondReadingHtml = hide2nd ? '' : `
                    <div class="form-field">
                        <label class="field-label">2nd Reading</label>
                        <input type="text" id="${prefix}DetailsL2" class="form-control reading-field" maxlength="255">
                    </div>`;

    const psalmTextHtml = hidePsalmText ? '' : `
                    <div class="form-field">
                        <label class="field-label">Psalm Text</label>
                        <input type="text" id="${prefix}DetailsPsalmText" class="form-control reading-field" maxlength="255">
                    </div>`;

    const gospelVerseHtml = hideGospelVerse ? '' : `
                    <div class="form-field">
                        <label class="field-label">Gospel Verse</label>
                        <input type="text" id="${prefix}DetailsGospelVerse" class="form-control reading-field">
                    </div>`;

    // Reading Number (falls nicht ausgeblendet) — steht NEBEN „Gospel Verse" im 2-Spalten-Grid.
    const readingNumberField = hideReadingNum ? '' : `
                    <div class="form-field">
                        <label class="field-label">Reading Number</label>
                        <input type="text" id="${prefix}DetailsReadingNumber" class="form-control">
                    </div>`;

    return `
        <div class="readings-sidebar">
            <div class="section-title">Readings</div>
            <div class="readings-column">
                <div class="readings-grid">
                    <div class="form-field">
                        <label class="field-label">1st Reading</label>
                        <input type="text" id="${prefix}DetailsL1" class="form-control reading-field" maxlength="255">
                    </div>${psalmTextHtml}${secondReadingHtml}
                    <div class="form-field">
                        <label class="field-label">Gospel</label>
                        <input type="text" id="${prefix}DetailsEv" class="form-control reading-field" maxlength="255">
                    </div>${gospelVerseHtml}${readingNumberField}
                </div>
                <div class="readings-changed-row" id="${prefix}ReadingsChanged" hidden>
                    <span>Differs from the calendar</span>
                    <button type="button" id="${prefix}ReadingsReset" class="readings-reset-btn">Reset to calendar</button>
                </div>
                <div class="form-field readings-ai-summary">
                    <label class="field-label">${authService.canUseAi() ? `<button type="button" id="${prefix}AiOverviewBtn" class="ai-overview-brain" title="Click to generate the AI overview">&#129504;</button> ` : ''}AI Overview</label>
                    <textarea id="${prefix}DetailsReadingsSummary" class="form-control reading-field" rows="${aiRows}" readonly placeholder="Click the &#129504; to generate the AI overview."></textarea>
                </div>
                <div class="readings-action-row">
                    <button type="button" id="${prefix}LinkBtn" class="btn ghost" data-behavior="usccb-link" style="width:100%;">&#128214; Readings (USCCB)</button>
                </div>
                ${extraFieldsHtml}
            </div>
        </div>
    `;
}


/**
 * Generate archive-mode dialog HTML.
 * Uses the shared generateFieldHtml() for fields, with archive-specific layout.
 */
/**
 * Prüft ob ein LiturgicalUse-Tag für ein Werk aktiv ist.
 * Single Source of Truth: M:N-Tabelle `WorkLiturgicalUse`.
 * Backend liefert die IDs als Array in `rec.LiturgicalUse`.
 * Backwards-Compat: akzeptiert auch String/Komma-Liste falls noch alte Daten.
 */
function isLiturgicalUseActive(rec, lu) {
    if (!rec || !lu) return false;
    const luId = String(lu.LiturgicalUseID || lu.id || '');
    if (!luId) return false;
    const v = rec.LiturgicalUse;
    if (Array.isArray(v)) return v.map(String).includes(luId);
    if (typeof v === 'string' && v) {
        const list = v.startsWith('[')
            ? (() => { try { return JSON.parse(v).map(String); } catch { return []; } })()
            : v.split(',').map(s => s.trim()).filter(Boolean);
        return list.includes(luId);
    }
    return false;
}

/**
 * Eintraege fuer die Hymnal-Tabelle einer HymnTune: der Eintrag selbst zuerst, dann alle anderen
 * HymnTunes mit derselben Tune und demselben Titel (Gross-/Kleinschreibung und Satzzeichen egal),
 * nach Hymnal sortiert. Ohne Tune nur der Eintrag selbst — gleicher Titel allein reicht nicht.
 */
function sameHymnEntries(rec) {
    const tuneId = getField(rec, 'TunesID');
    if (!tuneId) return [rec];
    const titleKey = t => String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    const selfId = String(rec.id ?? rec.WorksID ?? '');
    const key = titleKey(getField(rec, 'Title'));
    const hymnalName = w => {
        const hId = getField(w, 'HymnalsID');
        return hId ? (hymnalsData.find(h => String(h.id ?? h.HymnalsID) === String(hId))?.Name || '') : '';
    };
    const others = (worksData || []).filter(w =>
        String(w.id ?? w.WorksID) !== selfId
        && String(getField(w, 'CategoryID')) === '4'
        && String(getField(w, 'TunesID') || '') === String(tuneId)
        && titleKey(getField(w, 'Title')) === key
    ).sort((a, b) => (hymnalName(a) || '\uffff').localeCompare(hymnalName(b) || '\uffff'));
    return [rec, ...others];
}

function generateArchiveDialogHtml(layout, opts = {}) {
    const name = layout.name;
    const p = opts.archivePrefix || archivePrefix(layout);
    const rec = opts.archiveRecord || {};
    const aData = opts.archiveData || {};

    // Build field rows from sections via shared pipeline.
    // Felder mit position:"after-editions" werden NACH der Editions-Tabelle gerendert
    // (z.B. "Organ Works on this Tune" direkt unter der Hymnal-Liste — schema-getrieben).
    const allFields = (layout.sections?.[0]?.fields) || [];
    // Sammelband-Haupteintrag (Nutzerwunsch 09.10.2026): nur Titel, Komponist, Opus, Format/Sprache/Besetzung —
    // Tonart, Dauer, Schwierigkeit, Hymn Tune, Links, Description, Preferred, Rating, OLQA Archive, Lizenz
    // gehoeren zu den Stuecken. Der Band bekommt stattdessen Verlag/Ausgabe und (im Bearbeiten) „Entry is complete".
    const recIdForAlbum = String(rec.WorksID ?? rec.Id ?? rec.id ?? '');
    const isAlbum = Number(getField(rec, 'IsCollection')) === 1
        || (dataService.get('Works') || aData.works || []).some(w => String(getField(w, 'ParentWorkID') || '') === recIdForAlbum);
    const ALBUM_FIELD_TYPES = new Set(['archive-title', 'archive-composer', 'archive-opus', 'archive-digital', 'archive-language', 'archive-instruments-text', 'archive-instrumentation']);
    const fields = allFields.filter(f => f.position !== 'after-editions' && f.position !== 'right' && (!isAlbum || ALBUM_FIELD_TYPES.has(f.type)));
    const afterEditionFields = allFields.filter(f => f.position === 'after-editions');
    const rightFields = allFields.filter(f => f.position === 'right');  // → rechte Spalte
    const fieldOpts = { ...opts, archiveRecord: rec, archiveData: aData };
    const albumPublisher = String(getField(rec, 'Publisher') || '');
    const albumExtraHtml = !isAlbum ? '' : `
        <div class="${p}-field">
            <label>Edition / Publisher</label>
            <span class="view-only empty-dash">${esc(albumPublisher) || '\u2013'}</span>
            <input type="text" class="edit-only" id="dm-publisher" data-db-key="Publisher" value="${escapeAttr(albumPublisher)}" placeholder="e.g. Breitkopf & Härtel, EB 8801" />
        </div>
        <div class="${p}-field edit-only">
            <label class="checkbox-label">
                <input type="checkbox" id="dm-completed" data-db-key="Completed" ${getField(rec, 'Completed') ? 'checked' : ''}/>
                Entry is complete
            </label>
        </div>`;
    const fieldsHtml = generateArchiveRowsHtml(fields, p, fieldOpts) + albumExtraHtml;
    const afterEditionsHtml = isAlbum ? '' : generateArchiveRowsHtml(afterEditionFields, p, fieldOpts);
    const rightFieldsHtml = isAlbum ? '' : generateArchiveRowsHtml(rightFields, p, fieldOpts);

    // ── Hymnal-Tabelle (nur HymnTune-Layout) ─────────────────────────────────
    // Alle HymnTunes mit derselben Tune UND demselben Titel (siehe sameHymnEntries) — auch
    // Eintraege ohne Hymnal. Ohne Tune nur der Eintrag selbst, damit man Hymnal/Nummer setzen kann.
    let editionsHtml = '';
    if (layout.categoryId === 4) {
        const allEntries = sameHymnEntries(rec);

        // Hymnal + Tune options für Inline-Edit
        const hymnalOpts = hymnalsData.map(h => {
            const hid = String(h.id ?? h.HymnalsID ?? '');
            return `<option value="${hid}">${esc(h.Name || '')}</option>`;
        }).join('');
        const tuneOpts = tunesData.map(t => {
            const tid = String(t.id ?? t.TunesID ?? '');
            return `<option value="${tid}">${esc(getField(t, 'Tune') || '')}</option>`;
        }).join('');
        const keyOptsHtml = '<option value="">–</option>' +
            ['C-Major','G-Major','D-Major','A-Major','E-Major','B-Major','F#-Major','Gb-Major',
             'Db-Major','Ab-Major','Eb-Major','Bb-Major','F-Major',
             'a-minor','e-minor','b-minor','f#-minor','c#-minor','g#-minor','d#-minor','eb-minor',
             'bb-minor','f-minor','c-minor','g-minor','d-minor']
            .map(v => `<option value="${v}">${v.replace('-', ' ')}</option>`).join('');

        const mkRow = (e, isSelf) => {
            const eid    = String(e.id ?? e.WorksID ?? '');
            const hId    = getField(e, 'HymnalsID');
            const hName  = hId ? (hymnalsData.find(h => String(h.id ?? h.HymnalsID) === String(hId))?.Name || '–') : '–';
            const num    = getField(e, 'Hymnal Number') || '';
            const tId    = getField(e, 'TunesID');
            const tName  = tId ? (_tuneNameById?.get(String(tId)) || '–') : '–';
            const key    = getField(e, 'Key') || '';
            const fCount = filesData.filter(f => String(getField(f, 'WorksID')) === eid).length;

            // View-Zeile (normal). Eigener Eintrag hervorgehoben; die anderen lassen sich oeffnen.
            const viewRow = `<tr class="${p}-edition-view-row${isSelf ? ' ' + p + '-edition-self' : ''}" data-ed-id="${eid}">
                <td>${esc(hName)}</td>
                <td>${num || '–'}</td>
                <td class="${p}-ed-tune">${esc(tName)}</td>
                <td>${esc(key) || '–'}</td>
                <td class="${p}-ed-files">
                    <button class="${p}-ed-view-btn" data-ed-view="${eid}" data-ed-title="${esc(hName + (num ? ' #' + num : ''))}" title="Scores: view, add, delete">📄 ${fCount || 0}</button>
                </td>
                <td class="${p}-ed-actions">
                    <button class="${p}-ed-edit-btn" data-ed-edit="${eid}" title="Edit">✏️</button>
                    ${isSelf ? '' : `<button class="${p}-ed-open-btn" data-open-work="${eid}" title="Open this entry">↗</button>`}
                </td>
            </tr>`;

            // Edit-Zeile (inline form, initial hidden)
            const editRow = `<tr class="${p}-edition-edit-row" data-ed-edit-id="${eid}" style="display:none">
                <td><select class="${p}-ed-inp ${p}-ed-hymnal-sel" data-field="HymnalsID">
                    <option value="">–</option><option value="__new__">➕ New hymnal…</option>${hymnalOpts.replace(`value="${hId}"`, `value="${hId}" selected`)}
                </select></td>
                <td><input class="${p}-ed-inp" data-field="Hymnal Number" type="text" value="${esc(num)}" placeholder="#" style="width:60px"></td>
                <td><select class="${p}-ed-inp" data-field="TunesID">
                    <option value="">–</option>${tuneOpts.replace(`value="${tId}"`, `value="${tId}" selected`)}
                </select></td>
                <td><select class="${p}-ed-inp" data-field="Key">
                    ${keyOptsHtml.replace(`value="${key}"`, `value="${key}" selected`)}
                </select></td>
                <td colspan="2" class="${p}-ed-save-cell">
                    <button class="${p}-ed-save-btn" data-ed-save="${eid}">✓ Save</button>
                    <button class="${p}-ed-cancel-btn" data-ed-cancel="${eid}">✗</button>
                </td>
            </tr>`;

            return viewRow + editRow;
        };

        const rows = allEntries.map((e, i) => mkRow(e, i === 0)).join('');

        editionsHtml = `
            <div class="${p}-editions">
                <table class="${p}-editions-table">
                    <thead><tr><th>Hymnal</th><th>#</th><th>Tune</th><th>Key</th><th>Scores</th><th></th></tr></thead>
                    <tbody>${rows}</tbody>
                </table>
            </div>`;
    }
    // ────────────────────────────────────────────────────────────────────────

    const fileCount = opts.archiveFileCount || 0;
    const links = opts.archiveLinks || [];
    const liturgicalUse = opts.archiveLiturgicalUse || [];
    const firstYt = links.map(l => ytId(l.Url)).find(Boolean);

    const recId = String(rec.WorksID || rec.Id || '');
    // Notenvorschau als dritte Spalte (layout.previewColumn, z. B. Chor): nur wenn es ein
    // Noten-PDF gibt — sonst keine Spalte, das Modal bleibt so breit wie bisher.
    // Befuellt wird sie vom Behavior archive-pdf-preview (params.target: 'column').
    const hasScorePdf = !!layout.previewColumn && (filesData || []).some(f =>
        String(f.WorksID) === recId
        && Number(f.FileTypes) !== 12 && Number(f.FileTypes) !== 14
        && String(f.FilePath || f.FileName || '').toLowerCase().endsWith('.pdf'));
    const recordings = (filesData || []).filter(f => {
        if (String(getField(f, 'WorksID')) !== recId) return false;
        const ftId = getField(f, 'FileTypes');
        const typeName = ftId != null ? getFileTypeName(ftId) : '';
        const isRecordingType = typeName === 'recording' || typeName === 'rehearsal track';
        const fname = String(getField(f, 'FileName') || '').toLowerCase();
        // Audio UND Video (Hörbeispiele der Section Leader liegen oft als .mp4 vor)
        const isMedia = /\.(mp3|m4a|wav|ogg|aac|mp4|m4v|mov|webm)$/.test(fname);
        return isRecordingType && isMedia;
    });

    // Practice tracks (MIDI / MusicXML) attached to this work — listed in the links table.
    const practiceFiles = (filesData || []).filter(f => {
        if (String(getField(f, 'WorksID')) !== recId) return false;
        const fname = String(getField(f, 'FileName') || '').toLowerCase();
        return /\.(midi?|musicxml|xml|mxl)$/.test(fname);
    });

    // ---- Right sidebar ----
    let rightHtml = '';

    // Links section — versteckt, wenn keine Links UND Recordings vorhanden sind
    const hideEmptyLinks = links.length === 0 && practiceFiles.length === 0 && recordings.length > 0;
    if (layout.hasLinks && !hideEmptyLinks) {
        const linksContent = links.length
            ? `<div class="${p}-links-player" id="dm-player"${firstYt ? '' : ' style="display:none"'}>${firstYt ? `<iframe src="https://www.youtube-nocookie.com/embed/${firstYt}?rel=0" allowfullscreen></iframe>` : ''}</div>
               <div class="${p}-links-list">${links.map(l => {
                const vid = ytId(l.Url);
                const isFirst = vid && vid === firstYt;
                let host = 'Link';
                try { host = new URL(l.Url).host.replace('www.', ''); } catch { }
                return `<a href="${esc(l.Url)}" data-url="${esc(l.Url)}" data-ytid="${vid || ''}" class="${isFirst ? 'active-link' : ''}">${vid ? '\u25B6' : '\u2197'} ${host}</a>`;
            }).join('')}</div>
               <button type="button" class="${p}-add-link">\u002B Add Link</button>`
            : `<span class="empty-dash">\u2013</span><button type="button" class="${p}-add-link">\u002B Add Link</button>`;

        rightHtml += `<div class="${p}-field">
            <label>External Links</label>
            <div class="${p}-links${links.length ? ' has-links' : ''}">${linksContent}</div>
        </div>`;
    }

    // Recordings section — interne Audio/Video-Files (FileType "Recording" bzw. "Rehearsal Track").
    // Dateiname „<Typ> - <Titel>[ - <Label>] (<id>).mp3": angezeigt wird das Label (Titel und
    // Werk-ID fallen weg). Der Dateityp entscheidet: „Rehearsal Track" steht kompakt in
    // Stimmreihenfolge unter „Rehearsal tracks", „Recording" (ganze Aufnahmen) unter „Recordings".
    if (recordings.length > 0) {
        const workTitle = String(rec.Title || '').trim().toLowerCase();
        const PART_ORDER = ['sopran', 'alt', 'tenor', 'bar', 'bass', 'balanced', 'piano'];
        const items = recordings.map(r => {
            const fileName = getField(r, 'FileName') || '';
            let label = String(fileName).replace(/\.[^.]+$/, '').replace(/^(Recording|Rehearsal Track)\s*-\s*/i, '').replace(/\s*\(\d+\)\s*$/, '').trim();
            if (workTitle && label.toLowerCase().startsWith(workTitle)) {
                label = label.slice(workTitle.length).replace(/^\s*[-–:]\s*/, '').trim();
            }
            if (!label) label = 'Recording';
            const ftId = getField(r, 'FileTypes');
            const isPart = (ftId != null ? getFileTypeName(ftId) : '') === 'rehearsal track';
            const order = PART_ORDER.findIndex(k => label.toLowerCase().includes(k));
            return { r, fileName, label, isPart, order: order < 0 ? 99 : order };
        });
        const player = (i, compact) => {
            const wid = getField(i.r, 'WorksID');
            const url = `/src/server/download.php?worksId=${wid}&file=${encodeURIComponent(i.fileName)}`;
            const downloadUrl = `${url}&download=1`;
            const media = /\.(mp4|m4v|mov|webm)$/i.test(i.fileName)
                ? `<video controls preload="metadata" playsinline src="${esc(url)}"></video>`
                : `<audio controls preload="none" src="${esc(url)}"></audio>`;
            return `<div class="${p}-recording${compact ? ' compact' : ''}">
                <div class="${p}-recording-head">
                    <span class="${p}-recording-label">${esc(i.label)}</span>
                    <a class="${p}-recording-download" href="${esc(downloadUrl)}" download="${esc(i.fileName)}" title="Download">&#128229;</a>
                </div>
                ${media}
            </div>`;
        };
        const full  = items.filter(i => !i.isPart);
        const parts = items.filter(i => i.isPart).sort((a, b) => a.order - b.order || a.label.localeCompare(b.label));
        if (full.length) rightHtml += `<div class="${p}-field">
            <label>Recordings</label>
            <div class="${p}-recordings">${full.map(i => player(i, false)).join('')}</div>
        </div>`;
        // Übetracks kompakt: Stimmen als Knöpfe im Raster, darunter EIN gemeinsamer Player
        // (verdrahtet im Behavior archive-links) — vier volle Player schoben den Rest weit nach unten.
        if (parts.length) {
            const src = i => `/src/server/download.php?worksId=${getField(i.r, 'WorksID')}&file=${encodeURIComponent(i.fileName)}`;
            rightHtml += `<div class="${p}-field">
            <label>Rehearsal tracks</label>
            <div class="${p}-tracks">
                <div class="${p}-track-chips">${parts.map(i => `<button type="button" class="${p}-track-chip" data-src="${esc(src(i))}" data-name="${esc(i.fileName)}" title="Play ${esc(i.label)}">\u25B6 ${esc(i.label)}</button>`).join('')}</div>
                <div class="${p}-track-player" hidden>
                    <audio controls preload="none"></audio>
                    <a class="${p}-recording-download" href="#" download title="Download">&#128229;</a>
                </div>
            </div>
        </div>`;
        }
    }

    // Tags section (view mode)
    if (layout.hasTags) {
        const activeTags = liturgicalUse.filter(lu =>
            isLiturgicalUseActive(rec, lu)
        );
        const tagsViewHtml = liturgicalUse.map(lu => {
            const isActive = isLiturgicalUseActive(rec, lu);
            const id = lu.LiturgicalUseID || lu.id || '';
            return `<span class="${p}-tag${isActive ? ' active' : ''}" data-id="${id}">${esc(lu.LiturgicalUse)}</span>`;
        }).join('') + `<span class="empty-dash tags-empty">${activeTags.length === 0 ? '\u2013' : ''}</span>`;

        rightHtml += `<div class="${p}-field view-only">
            <label>Liturgical Use</label>
            <div class="${p}-tags" id="dm-tags-view">${tagsViewHtml}</div>
        </div>`;
    }

    // Status-Felder (Preferred, Rating, OLQA Archive, License, Copyright, Archive) stehen links unter
    // den Musik-Details im Zwei-Spalten-Raster — rechts bleiben Links und Aufnahmen, sonst wurde die
    // rechte Spalte sehr lang, während links Platz frei war.
    let statusHtml = '';
    let linksStatusHtml = '';   // Preferred/Lizenz in der rechten Spalte (Chor): in der Ansicht nebeneinander
    let licLinksStart = 0;

    // Preferred checkbox — layout.preferredPosition: 'links' stellt es in die rechte Spalte unter die
    // externen Links (Chor, Platz im Status-Block; Nutzerwunsch 10.10.2026), sonst im Status-Block.
    if (layout.hasPreferred) {
        const isPreferred = !!(getField(rec, 'Preferred'));
        const preferredHtml = `<div class="${p}-field">
            <label>Preferred</label>
            <span class="view-only dm-preferred-view">${isPreferred ? '★ Yes' : '–'}</span>
            <label class="edit-only checkbox-label">
                <input type="checkbox" id="dm-preferred" data-db-key="Preferred" ${isPreferred ? 'checked' : ''}/>
                Mark as Preferred
            </label>
        </div>`;
        if (layout.preferredPosition === 'links') linksStatusHtml += preferredHtml; else statusHtml += preferredHtml;
    }

    // One-and-Done choir suitability (Stück mit nur einer Probe auffuehrbar)
    if (layout.hasOneAndDone) {
        const isOneAndDone = !!(getField(rec, 'OneAndDone'));
        statusHtml += `<div class="${p}-field">
            <label>One &amp; Done Choir</label>
            <span class="view-only dm-oneanddone-view">${isOneAndDone ? '🎯 Suitable' : '–'}</span>
            <label class="edit-only checkbox-label">
                <input type="checkbox" id="dm-oneanddone" data-db-key="OneAndDone" ${isOneAndDone ? 'checked' : ''}/>
                Suitable for One &amp; Done choir
            </label>
        </div>`;
    }

    // „Bad" und „Done" standen frueher in der Leiste ueber dem Formular (adc-strip). Die ist in
    // allen Archiv-Dialogen weg — die beiden Haken sitzen im Bearbeiten-Modus, und in der
    // Ansicht zeigt sich nur, was auch gesetzt ist (refreshUnsetFlags).
    {
        const isBad  = !!(getField(rec, 'Disliked'));
        const isDone = !!(getField(rec, 'Completed'));
        statusHtml += `<div class="${p}-field">
            <label>Rating</label>
            <span class="view-only dm-bad-view">${isBad ? '👎 Bad' : '–'}</span>
            <label class="edit-only checkbox-label">
                <input type="checkbox" id="dm-bad" data-db-key="Disliked" ${isBad ? 'checked' : ''}/>
                Bad — do not use again
            </label>
        </div>`;
        // „Done" wird nicht angezeigt — der Haken steht nur im Bearbeiten-Modus.
        statusHtml += `<div class="${p}-field edit-only">
            <label class="checkbox-label">
                <input type="checkbox" id="dm-completed" data-db-key="Completed" ${isDone ? 'checked' : ''}/>
                Entry is complete
            </label>
        </div>`;
    }

    // OLQA Archive (Works.OLQAArchive, Migration 101) — gehört zum Repertoire von Our Lady Queen of Angels
    {
        const isOlqa = !!Number(getField(rec, 'OLQAArchive'));
        statusHtml += `<div class="${p}-field">
            <label>OLQA Archive</label>
            <span class="view-only dm-olqa-archive-view">${isOlqa ? '✅ Yes' : '–'}</span>
            <label class="edit-only checkbox-label">
                <input type="checkbox" id="dm-olqa-archive" data-db-key="OLQAArchive" ${isOlqa ? 'checked' : ''}/>
                OLQA Archive
            </label>
        </div>`;
    }

    // License (weekly license report, Insights → Licensing): which license covers the piece
    // and its number there. Always rendered, like St Ignatius Archive. Wie im Upload-Formular
    // (work-form.js): ein breiter Block „License & copyright" mit Hinweis, Copyright-Zeile im Baustein.
    // Layout-Schalter: licensePublisher:false (kein Publisher-Feld), licenseNumber:false (keine Song-Nr.),
    // licenseHint (eigener Hinweis) — Chormusik wird nie abgedruckt (Nutzerwunsch 10.10.2026).
    {
        const licSource = String(getField(rec, 'LicenseSource') || '');
        const licNumber = String(getField(rec, 'LicenseNumber') || '');
        // layout.licenseLabel: eigene Überschrift (Chor: nur „License")
        const licHint = layout.licenseHint !== undefined ? String(layout.licenseHint) : 'bulletin + license report — the line follows the required form, rights holder = Publisher';   // '' = kein Hinweis
        const licNumHtml = layout.licenseNumber === false ? ''
            : `<input type="text" id="dm-license-number" data-db-key="LicenseNumber" value="${escapeAttr(licNumber)}" maxlength="32" placeholder="Song no., e.g. 93604" style="margin-top:8px;" />`;
        const licHtml = `<div class="${p}-field ${p}-field-wide">
            <div class="${p}-field-head"><label>${esc(layout.licenseLabel || 'License & copyright')}${licHint ? ` <span class="${p}-field-hint">${esc(licHint)}</span>` : ''}</label>
                <button type="button" class="${p}-lic-read edit-only" data-lic-read title="Read the © notice from the score PDF with AI and fill the line">📄 Read © from PDF</button></div>
            <span class="view-only dm-license-view">${esc(licenseViewText(licSource, layout.licenseNumber === false ? '' : licNumber))}</span>
            <div class="edit-only">
                <!-- OLQA: Lizenz-Auswahl + Copyright-Zeile nach Vorschrift (src/core/license-builder.js);
                     die versteckten Felder nimmt das normale Speichern (data-db-key) mit -->
                <div data-lic-builder></div>
                <input type="hidden" id="dm-license-source" data-db-key="LicenseSource" value="${escapeAttr(licSource)}">
                <input type="hidden" id="dm-copyright" data-db-key="CopyrightText" value="${escapeAttr(String(getField(rec, 'CopyrightText') || ''))}">
                <input type="hidden" id="dm-publisher" data-db-key="Publisher" value="${escapeAttr(String(getField(rec, 'Publisher') || ''))}">
                ${licNumHtml}
            </div>
        </div>`;
        // licensePosition: 'links' → rechte Spalte (unter Preferred), sonst Status-Block
        licLinksStart = linksStatusHtml.length;   // statusPosition 'links': übrige Status-Felder vor die Lizenz
        if (layout.licensePosition === 'links') linksStatusHtml += licHtml; else statusHtml += licHtml;
    }

    // OLQA: Copyright-Zeile fürs Bulletin (Works.CopyrightText, src/core/license-info.js) —
    // steht in der Copyright-Liste der Übersichtsdatei. Nur in der Ansicht; beim Bearbeiten steht sie
    // im Lizenz-Baustein oben (wie im Upload-Formular).
    {
        const credit = String(getField(rec, 'CopyrightText') || '');
        // Leer oder bei einer Lizenzart ohne Zeile (licenseHideLineFor, z. B. Chor + Public domain): gar nicht zeigen
        const noLine = (layout.licenseHideLineFor || []).includes(String(getField(rec, 'LicenseSource') || ''));
        const crHtml = credit === '' || noLine ? '' : `<div class="${p}-field ${p}-field-wide view-only">
            <label>Copyright</label>
            <span class="view-only dm-copyright-view" style="white-space:pre-line">${esc(credit)}</span>
        </div>`;
        if (layout.licensePosition === 'links') linksStatusHtml += crHtml; else statusHtml += crHtml;
    }

    // Archive (Yes/No + free-text location)
    if (layout.hasArchive) {
        const isArchived = !!(getField(rec, 'Archived'));
        const archiveLoc = getField(rec, 'ArchiveLocation') || '';
        statusHtml += `<div class="${p}-field">
            <label>Archive</label>
            <span class="view-only dm-archived-view">${isArchived ? `✅ Yes${archiveLoc ? ' — ' + esc(archiveLoc) : ''}` : '–'}</span>
            <label class="edit-only checkbox-label">
                <input type="checkbox" id="dm-archived" data-db-key="Archived" ${isArchived ? 'checked' : ''}/>
                Archived
            </label>
            <div class="edit-only${isArchived ? '' : ' hidden'}" id="dm-archive-location-field" style="margin-top:8px;">
                <label>Where</label>
                <input type="text" id="dm-archive-location" data-db-key="ArchiveLocation" value="${escapeAttr(archiveLoc)}" placeholder="e.g. Cabinet 3, Binder B" />
            </div>
        </div>`;
    }

    // Ansicht: Preferred und Lizenz nebeneinander, Copyright-Zeile darunter (CSS .links-status); Bearbeiten: untereinander.
    // layout.statusPosition 'links' (Chor, 10.10.2026): der ganze Block „Status & License“ steht in der mittleren
    // Spalte unter den Übetracks — Preferred, One & Done, Rating, OLQA Archive …, dann Lizenz und Copyright.
    if (layout.statusPosition === 'links' && statusHtml) {
        linksStatusHtml = linksStatusHtml.slice(0, licLinksStart) + statusHtml + linksStatusHtml.slice(licLinksStart);
        statusHtml = '';
    }
    if (linksStatusHtml) rightHtml += `<div class="${p}-links-status">${layout.statusPosition === 'links' ? `<div class="${p}-divider"><span>Status &amp; License</span></div>` : ''}${linksStatusHtml}</div>`;

    // Tags edit section (below layout, visible in edit mode)
    let tagsEditHtml = '';
    if (layout.hasTags) {
        const editTags = liturgicalUse.map(lu => {
            const isActive = isLiturgicalUseActive(rec, lu);
            return `<span class="${p}-tag${isActive ? ' active' : ''}" data-id="${lu.LiturgicalUseID}" data-name="${esc(lu.LiturgicalUse)}">${esc(lu.LiturgicalUse)}</span>`;
        }).join('');
        tagsEditHtml = `<div class="${p}-field edit-only" style="margin-top:16px;">
            <label>Liturgical Use</label>
            <div class="${p}-tags ${p}-tags-edit" id="dm-tags">${editTags}</div>
        </div>`;
    }

    const hasBehavior = (bName) => (layout.behaviors || []).some(b => (typeof b === 'string' ? b : b.name) === bName);
    const showPrint = hasBehavior('archive-print-label');

    return `
        <div class="${name}-detail-header">
            <span class="cat-badge view-only">${esc(layout.badge)}</span>
            <select class="cat-badge-select edit-only" id="dm-category-switch" data-current="${esc(rec.CategoryID != null ? String(rec.CategoryID) : '')}" title="Switch category (layout)">${
                categoryOptionsHtml(aData.category || [], rec.CategoryID || '', { assignable: true })
            }</select>
            <h2>${esc((rec.Opus && !(rec.Title || '').toLowerCase().includes(rec.Opus.trim().toLowerCase()) ? rec.Opus.trim() + ', ' : '') + (rec.Title || ''))}</h2>
            ${showPrint ? `<button class="hdr-btn btn-print" title="Print">\u{1F3F7}\uFE0F</button>` : ''}
            <button class="hdr-btn btn-reanalyze" title="Re-analyze with AI" hidden>\u{1FA84}</button>
            <button class="hdr-btn btn-edit" title="Edit">\u270F\uFE0F</button>
            ${authService.canDeleteWork(rec, dataService.get('Works') || []) ? `<button class="hdr-btn del btn-delete" title="Delete">\u{1F5D1}\uFE0F</button>` : ''}
            ${helpButtonHtml(layout.name, 'archive', 'hdr-btn')}
            <button class="close-btn">\u00D7</button>
        </div>
        <div class="${name}-detail-body">
            <div class="${p}-layout${isAlbum ? ' is-album' : ''}">
                <div class="${p}-left">
                    ${fieldsHtml}
                    <div class="adc-rule-slot" hidden></div>
                    ${editionsHtml}
                    ${afterEditionsHtml}
                    ${!isAlbum && statusHtml ? `<div class="${p}-status-block">
                        <div class="${p}-divider"><span>Status &amp; License</span></div>
                        <div class="${p}-row-2 ${p}-status-grid">${statusHtml}</div>
                    </div>` : ''}
                </div>
                <div class="${p}-right">${isAlbum ? '' : rightHtml}${rightFieldsHtml ? `<div class="${p}-right-extra">${rightFieldsHtml}</div>` : ''}</div>
                ${hasScorePdf ? `<div class="${p}-preview-col"></div>` : ''}
            </div>
            ${isAlbum ? '' : tagsEditHtml}
            ${(hasBehavior('archive-documents') || layout.allowedFileTypes?.length > 0) ? `<div class="${p}-docs">
                <button type="button" class="btn btn-view" title="Show, add and delete scores">\u{1F4E4} \u{1F4C4} Scores <span class="badge">${fileCount}</span></button>
            </div>` : ''}
        </div>
        <div class="${name}-detail-footer">
            <button class="${p}-btn secondary btn-cancel">Cancel</button>
            <button class="${p}-btn primary btn-save">Save</button>
        </div>
    `;
}

/** Knöpfe, die Mails verschicken bzw. KI nutzen — weg bei den Ausnahmen noEmail/noAi (z. B. Bulletin-Rolle). */
const BEHAVIOR_BUTTONS = new Set(['mass-setting-loader', 'download-all', 'schola-pdf', 'cantor-email', 'generate-scores',
    'couple-email', 'organist-email', 'oneanddone-invite', 'ai-repertoire-suggest']);
const BEHAVIOR_NEEDS = {
    'cantor-email': 'email', 'couple-email': 'email', 'organist-email': 'email', 'oneanddone-invite': 'email',
    'ai-repertoire-suggest': 'ai',
};
/** Bulletin-Rolle (Benutzer.AccessRole): im Service-Fenster nur „Download Bulletin“ (= Download All), keine Anhänge. */
function isBulletinUser() {
    return authService.getUser()?.accessRole === 'bulletin';
}
function behaviorAllowed(name) {
    if (isBulletinUser() && BEHAVIOR_BUTTONS.has(name) && name !== 'download-all') return false;
    const need = BEHAVIOR_NEEDS[name];
    if (need === 'email') return authService.canSendEmail();
    if (need === 'ai') return authService.canUseAi();
    return true;
}

function renderBehaviorButton(name, prefix, behaviorEntry) {
    if (!behaviorAllowed(name)) return null;
    const cap = capitalize(prefix);
    switch (name) {
        case 'mass-setting-loader':
            return `<button type="button" class="btn ghost behavior-btn" id="btn${cap}MassSetting" data-behavior="mass-setting-loader">\u{2699}\uFE0F Load Mass Setting</button>`;
        case 'download-all':
            return `<button type="button" class="btn ghost" id="btn${cap}DownloadAll">&#128229; ${isBulletinUser() ? 'Download Bulletin' : 'Download All'}</button>`;
        case 'worship-aid':
            // Funeral: als Feld unter Gospel in der Readings-Spalte (behavior-button), sonst in der Fußleiste
            return `<div class="worship-aid-btns" style="display:flex;gap:8px;width:100%;margin-top:10px;">`
                + `<button type="button" class="btn ghost" style="flex:1 1 0;margin:0;" id="btn${cap}WorshipAid" title="Worship Aid Studio: preview, hide elements, choose verses and lines of music (Letter, up to 4 pages)">\u{1F4D6} Worship Aid</button>`
                + `</div>`;
        case 'rehearsal-print':
            return `<button type="button" class="btn ghost" id="btn${cap}PrintPlan" title="Rehearsal plan as PDF">\u{1F5A8}\uFE0F Print plan</button>`;
        case 'sub-conductor':
            return `<button type="button" class="btn ghost" id="btn${cap}SubConductor" title="Substitute conductor for this rehearsal">\u{1F3BC} Substitute conductor</button>`;
        case 'schola-pdf':
            return `<button type="button" class="btn ghost behavior-btn" id="btn${cap}ScholaPdf" data-behavior="schola-pdf" title="One clean PDF of the Gregorian chants the Schola sings" style="display:none;">\u{1F3BC} Schola PDF</button>`;
        case 'cantor-email':
            return `<button type="button" class="btn primary" id="btn${cap}Email">&#128196; PDF for Musicians</button>`;
        case 'generate-scores':
            return `<button type="button" class="btn ghost" id="btn${cap}GenScores" title="Generate & save all role PDFs directly (overwrites existing) — no email">&#128257; Generate PDFs</button>`;
        case 'couple-email':
            return `<button type="button" class="btn primary behavior-btn" id="btn${cap}CoupleEmail" data-behavior="couple-email">\u{2709}\uFE0F Email Couple</button>`;
        case 'organist-email':
            return `<button type="button" class="btn ghost behavior-btn" id="btn${cap}OrganistEmail" data-behavior="organist-email">\u{1F4E7} Email Organist</button>`;
        case 'readings-section':
            return null; // rendered as auto-generated sidebar
        case 'oneanddone-invite':
            return `<button type="button" class="btn ghost behavior-btn" id="btn${cap}OneAndDone" data-behavior="oneanddone-invite">\u{1F3B6} Invite One & Done Singers</button>`;
        case 'choir-suggestions':
            return null; // Placeholder wird in der Readings-Sidebar gerendert (generateReadingsHtml)
        case 'choir-multiselect': {
            const params = typeof behaviorEntry === 'object' ? (behaviorEntry.params || {}) : {};
            const showWarmUp = params.showWarmUp !== false;
            return `
                <div class="choir-ms-inline" id="${prefix}DetailsChoirMs" data-behavior="choir-multiselect">
                    ${showWarmUp ? `
                        <span class="choir-ms-label choir-warmup-label">Warm-Up</span>
                    ` : ''}
                    <span class="choir-ms-label choir-ms-static-label" style="${showWarmUp ? 'margin-left:8px;' : ''}">Choir(s)</span>
                    <div class="choir-ms-wrapper">
                        <div class="choir-ms-trigger">
                            <span class="choir-ms-text">No Choir selected</span>
                            <span class="choir-ms-arrow">&#9662;</span>
                        </div>
                        <div class="choir-ms-dropdown"></div>
                    </div>
                </div>
            `;
        }
        default:
            return null;
    }
}

function getDefaultBtnPosition(name) {
    const headerBehaviors = ['mass-setting-loader'];
    return headerBehaviors.includes(name) ? 'header' : 'footer';
}

function generateSectionHtml(section, prefix, opts = {}) {
    const columns = section.columns || 1;
    const collapsible = section.collapsible || false;
    const sectionId = section.id || `sec_${Math.random().toString(36).substr(2, 6)}`;

    // Sichtbare Felder ermitteln. Felder mit visibleWhen ohne Match werden entfernt,
    // ausser bei placeholder:true — dann bleibt ein _placeholder-Marker als leerer Slot.
    const visibleFields = [];
    (section.fields || []).forEach(field => {
        const visible = isFieldVisible(field);
        if (!visible && !hasPlaceholderSlot(field)) return;
        visibleFields.push(visible ? field : { _placeholder: true, id: field.id, column: field.column });
    });

    const gridClass = columns > 1 ? `music-grid cols-${columns}` : 'music-grid cols-1';

    // Custom column widths (inline style overrides the class)
    const widths = section.columnWidths && section.columnWidths.length === columns ? section.columnWidths : null;
    const gridStyle = widths ? `style="grid-template-columns: ${widths.map(w => w + '%').join(' ')};"` : '';

    const titleHtml = section.title
        ? `<div class="section-title${collapsible ? ' collapsible-title' : ''}" ${collapsible ? `onclick="this.closest('.music-section').classList.toggle('collapsed')"` : ''}>${escapeAttr(section.title)}${collapsible ? ' <span class="collapse-icon">&#9660;</span>' : ''}</div>`
        : '';

    // Row-flow: EIN Grid, das die Felder in Array-Reihenfolge zeilenweise links→rechts
    // umbricht (Service-Ablauf). Ausgeblendete Felder ohne Platzhalter fallen weg, die
    // folgenden ruecken nach — die Reihenfolge bleibt erhalten und kehrt sich nie um.
    if (section.flow === 'row') {
        const flowHtml = visibleFields.map(f => generateFieldHtml(f, prefix, opts)).join('');
        return `
            <div class="music-section" data-section-id="${sectionId}" ${collapsible ? 'data-collapsible="true"' : ''}>
                ${titleHtml}
                <div class="${gridClass} music-grid-flow" ${gridStyle}>
                    ${flowHtml}
                </div>
            </div>
        `;
    }

    // Column-major (default): pro Spalte ein eigener vertikaler Stack.
    // Felder mit ownRow:true stehen in einer eigenen Zeile über den Spalten (in ihrer Spalte, die
    // andere bleibt leer) — z. B. Funeral-Procession über Opening Hymn | Psalm (24.10.2026).
    const ownRow = visibleFields.filter(f => f.ownRow);
    const columnGroups = [];
    for (let i = 0; i < columns; i++) columnGroups.push([]);
    visibleFields.filter(f => !f.ownRow).forEach(field => {
        const col = Math.min(field.column || 0, columns - 1);
        columnGroups[col].push(field);
    });
    const columnsHtml = columnGroups.map(fields =>
        `<div class="music-column">${fields.map(f => generateFieldHtml(f, prefix, opts)).join('')}</div>`
    ).join('');
    const ownRowHtml = ownRow.map(field => {
        const col = Math.min(field.column || 0, columns - 1);
        const cells = Array.from({ length: columns }, (_, i) =>
            `<div class="music-column">${i === col ? generateFieldHtml(field, prefix, opts) : ''}</div>`).join('');
        return `<div class="${gridClass} music-grid-ownrow" ${gridStyle}>${cells}</div>`;
    }).join('');

    return `
        <div class="music-section" data-section-id="${sectionId}" ${collapsible ? 'data-collapsible="true"' : ''}>
            ${titleHtml}
            ${ownRowHtml}
            <div class="${gridClass}" ${gridStyle}>
                ${columnsHtml}
            </div>
        </div>
    `;
}

function generateFieldHtml(field, prefix, opts = {}) {
    if (field._placeholder) {
        return `<div class="form-field placeholder-field" data-field="${field.id}" data-field-type="placeholder" aria-hidden="true"></div>`;
    }

    const id = `${prefix}Details${field.id}`;
    const label = field.label || (field.registryKey && MUSIC_FIELD_REGISTRY[field.registryKey]?.label) || field.id;

    switch (field.type) {
        case 'music-select':
            return `
                <div class="form-field music-field-row" data-field="${field.id}" data-field-type="music-select">
                    <label class="field-label">${escapeAttr(label)}</label>
                    <div class="field-with-preview">
                        <select id="${id}" class="form-control"></select>
                        <button type="button" class="preview-btn" data-field="${field.id}">\u{1F441}</button>
                    </div>
                </div>
            `;

        case 'text':
            return `
                <div class="form-field" data-field="${field.id}" data-field-type="text">
                    ${field.hideLabel ? '' : `<label class="field-label">${escapeAttr(label)}</label>`}
                    <input type="text" id="${id}" class="form-control" placeholder="${escapeAttr(field.placeholder || '')}" />
                </div>
            `;

        case 'textarea': {
            const taHeight = field.height ? `style="min-height:${field.height}px;height:${field.height}px"` : '';
            return `
                <div class="form-field" data-field="${field.id}" data-field-type="textarea">
                    ${field.hideLabel ? '' : `<label class="field-label">${escapeAttr(label)}</label>`}
                    <textarea id="${id}" class="form-control notes-field" placeholder="${escapeAttr(field.placeholder || 'Add notes...')}" ${taHeight}>${''}</textarea>
                </div>
            `;
        }

        // Festtags-Notiz: gleiche Optik wie textarea, aber Wert kommt aus/geht in OccasionNotes
        // (anlass-gebunden, jedes Jahr gültig) statt in Dienste.Bemerkung.
        case 'occasion-note': {
            const taHeight = field.height ? `style="min-height:${field.height}px;height:${field.height}px"` : '';
            return `
                <div class="form-field occasion-note-field" data-field="${field.id}" data-field-type="occasion-note">
                    ${field.hideLabel ? '' : `<label class="field-label">${escapeAttr(label)}</label>`}
                    <textarea id="${id}" class="form-control notes-field" placeholder="${escapeAttr(field.placeholder || 'Note for this occasion – reappears every year…')}" ${taHeight}></textarea>
                </div>
            `;
        }

        case 'occasion-file': {
            // Festtags-Anhänge (PDF) — hängen am Anlass, erscheinen jedes Jahr wieder (siehe occasion-files.php).
            return `
                <div class="form-field occasion-file-field" data-field="${field.id}" data-field-type="occasion-file">
                    ${field.hideLabel ? '' : `<label class="field-label">${escapeAttr(label)}</label>`}
                    <div id="${id}" class="occasion-files"><div class="occf-empty">Loading…</div></div>
                </div>
            `;
        }

        case 'checkbox':
            return `
                <div class="form-field checkbox-field" data-field="${field.id}" data-field-type="checkbox">
                    <label class="checkbox-label">
                        <input type="checkbox" id="${id}" />
                        <span>${escapeAttr(label)}</span>
                    </label>
                </div>
            `;

        case 'select': {
            const selectOptions = (field.options || []).map(o => {
                const val = typeof o === 'string' ? o : o.value;
                const lbl = typeof o === 'string' ? o : o.label;
                return `<option value="${escapeAttr(val)}">${escapeAttr(lbl)}</option>`;
            }).join('');
            return `
                <div class="form-field" data-field="${field.id}" data-field-type="select">
                    <label class="field-label">${escapeAttr(label)}</label>
                    <select id="${id}" class="form-control">
                        <option value="">-- Select --</option>
                        ${selectOptions}
                    </select>
                </div>
            `;
        }

        case 'time':
            return `
                <div class="form-field" data-field="${field.id}" data-field-type="time">
                    <label class="field-label">${escapeAttr(label)}</label>
                    <input type="text" id="${id}" class="form-control" />
                </div>
            `;

        case 'time-pair': {
            const vonId = `${prefix}DetailsVon${field.pairIndex}`;
            const bisId = `${prefix}DetailsBis${field.pairIndex}`;
            return `
                <div class="form-field time-pair-field" data-field="${field.id}" data-field-type="time-pair">
                    <label class="field-label">${escapeAttr(label)}</label>
                    <div class="time-pair-inputs">
                        <input type="text" id="${vonId}" class="form-control time-input" />
                        <span class="time-separator">&ndash;</span>
                        <input type="text" id="${bisId}" class="form-control time-input" />
                    </div>
                </div>
            `;
        }

        case 'readonly':
            return `
                <div class="form-field" data-field="${field.id}" data-field-type="readonly">
                    <label class="field-label">${escapeAttr(label)}</label>
                    <input type="text" id="${id}" class="form-control" readonly />
                </div>
            `;

        case 'spacer':
            return `<div class="field-spacer" data-field="${field.id}" style="height:${field.height || 24}px"></div>`;

        case 'divider':   // Trennstrich mit Überschrift innerhalb einer Spalte (Proben: „Section Leader Rehearsal")
            return `<div class="field-divider${field.label ? '' : ' no-label'}" data-field="${field.id}"><span>${field.label ? escapeAttr(field.label) : '&nbsp;'}</span></div>`;

        case 'dismissal': {
            // Children's / OCIA Dismissal — exakt wie ein Music-Select gerendert (mit Preview-Auge).
            const kind = field.dismissalKind === 'ocia' ? 'ocia' : 'children';
            const workDbKey = kind === 'ocia' ? 'OCIADismissalWorkID' : 'ChildrenDismissalWorkID';
            const defaultLabel = kind === 'ocia' ? 'OCIA Dismissal' : "Children's Dismissal";
            const elId = `${prefix}Details${field.id}`;
            return `
                <div class="form-field music-field-row" data-field="${field.id}" data-field-type="dismissal"
                     data-dismissal-kind="${kind}" data-default-work-id="${field.defaultWorkId || ''}">
                    <label class="field-label">${escapeAttr(field.label || defaultLabel)}</label>
                    <div class="field-with-preview">
                        <select id="${elId}" class="form-control" data-db-key="${workDbKey}">
                            <option value="">— No Dismissal —</option>
                        </select>
                        <button type="button" class="preview-btn" data-field="${field.id}">\u{1F441}</button>
                    </div>
                </div>
            `;
        }

        case 'behavior-button': {
            // Check adminOnly from behaviors array
            const fieldUserIsAdmin = 'isAdmin' in opts ? opts.isAdmin : authService.isAdmin();
            if (!fieldUserIsAdmin && field.behaviorName) {
                const bEntry = (currentLayout?.behaviors || []).find(b =>
                    (typeof b === 'string' ? b : b.name) === field.behaviorName
                );
                if (typeof bEntry === 'object' && bEntry.adminOnly) return '';
            }
            if (!behaviorAllowed(field.behaviorName)) return '';
            const behaviorBtnHtml = renderBehaviorButton(field.behaviorName, prefix);
            return `
                <div class="form-field behavior-button-field" data-field="${field.id}" data-field-type="behavior-button">
                    ${behaviorBtnHtml || `<button type="button" class="btn ghost">${escapeAttr(label)}</button>`}
                </div>
            `;
        }

        // ---- Archive field types ----
        case 'archive-title': {
            const rec = opts.archiveRecord || {};
            return `<div class="${prefix}-field">
                <label>Title</label>
                <input type="text" id="dm-title" class="title-input" data-db-key="Title" value="${escapeAttr(rec.Title || '')}">
            </div>`;
        }

        case 'archive-opus': {
            const rec = opts.archiveRecord || {};
            // Opus steht nie im Titel (src/core/opus.js, serverseitig api/opus-lib.php) — hier
            // gibt es die Nummer, im Standard „Op. 65 No. 2" / „BWV 552". Leer: in der Ansicht aus.
            return `<div class="${prefix}-field ${prefix}-opus-field">
                <label>Opus / Catalog No.</label>
                <input type="text" id="dm-opus" data-db-key="Opus" value="${escapeAttr(rec.Opus || '')}" placeholder="e.g. Op. 65 No. 2, BWV 552">
            </div>`;
        }

        case 'archive-composer': {
            const rec = opts.archiveRecord || {};
            const aData = opts.archiveData || {};
            const composerOptions = (aData.composer || []).map(c => {
                const l = (c.LastName || '').trim();
                const f = (c.FirstName || '').trim();
                return { id: c.ComposerID, name: l && f && l !== 'Anonymous' ? `${l}, ${f}` : l || f || 'Unknown' };
            }).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
            return `<div class="${prefix}-field">
                <label>Composer</label>
                <select id="dm-composer" data-db-key="ComposerID">${selectOpts(composerOptions, 'id', 'name', rec.ComposerID)}</select>
            </div>`;
        }

        case 'archive-key': {
            const rec = opts.archiveRecord || {};
            return `<div class="${prefix}-field">
                <label>Key</label>
                <select id="dm-key" data-db-key="Key">${keyOpts(rec.Key)}</select>
            </div>`;
        }

        case 'archive-digital': {
            const rec = opts.archiveRecord || {};
            const isDigital = !!(rec.DigitalOnly && rec.DigitalOnly != 0);
            return `<div class="${prefix}-field">
                <label>Format</label>
                <span class="view-only dm-digital-view">${isDigital ? '💻 Digital only' : '–'}</span>
                <label class="edit-only checkbox-label">
                    <input type="checkbox" id="dm-digital" data-db-key="DigitalOnly" ${isDigital ? 'checked' : ''}/>
                    Digital only (no physical copy)
                </label>
            </div>`;
        }

        case 'archive-dismissal': {
            // Liturgy (Dismissals): wofür das Stück gedacht ist — CLOW (Kinder) und/oder OCIA.
            // Die Dismissal-Auswahl im Service-Fenster zeigt nur Stücke mit der passenden Markierung.
            const rec = opts.archiveRecord || {};
            const clow = Number(rec.DismissalCLOW) === 1, ocia = Number(rec.DismissalOCIA) === 1;
            const view = [clow ? 'CLOW (children)' : '', ocia ? 'OCIA' : ''].filter(Boolean).join(', ') || '–';
            return `<div class="${prefix}-field">
                <label>${escapeAttr(field.label || 'Dismissal')}</label>
                <span class="view-only">${escapeAttr(view)}</span>
                <label class="edit-only checkbox-label">
                    <input type="checkbox" id="dm-dismissal-clow" data-db-key="DismissalCLOW" ${clow ? 'checked' : ''}/> CLOW (Children's Liturgy of the Word)
                </label>
                <label class="edit-only checkbox-label">
                    <input type="checkbox" id="dm-dismissal-ocia" data-db-key="DismissalOCIA" ${ocia ? 'checked' : ''}/> OCIA
                </label>
            </div>`;
        }

        case 'archive-mass-part': {
            // Nur fuer Stuecke einer Messvertonung (Untereintrag in „Liturgy (Mass Settings)")
            const rec = opts.archiveRecord || {};
            if (!rec.ParentWorkID) return '';
            const cur = rec.MassPart || '';
            const guess = cur ? '' : (guessMassPart(rec.Title) || '');
            return `<div class="${prefix}-field">
                <label>Mass Part</label>
                <select id="dm-masspart" data-db-key="MassPart">
                    <option value="">–</option>
                    ${MASS_PARTS.map(p => `<option value="${escapeAttr(p)}"${(cur || guess) === p ? ' selected' : ''}>${escapeAttr(p)}</option>`).join('')}
                </select>
            </div>`;
        }

        case 'archive-difficulty': {
            const rec = opts.archiveRecord || {};
            return `<div class="${prefix}-field">
                <label>Difficulty</label>
                <select id="dm-diff" data-db-key="Difficulty">
                    <option value="">\u2013</option>
                    <option value="1"${rec.Difficulty == 1 ? ' selected' : ''}>Easy</option>
                    <option value="2"${rec.Difficulty == 2 ? ' selected' : ''}>Medium</option>
                    <option value="3"${rec.Difficulty == 3 ? ' selected' : ''}>Hard</option>
                </select>
            </div>`;
        }

        case 'archive-duration': {
            const rec = opts.archiveRecord || {};
            return `<div class="${prefix}-field">
                <label>Duration</label>
                <input type="text" id="dm-duration" data-db-key="Duration" value="${escapeAttr(formatDurationForDisplay(rec.Duration))}" placeholder="e.g. 4:30">
            </div>`;
        }

        case 'archive-rehearsals-needed': {
            // Probenplaner: Anzahl Chorproben bis zum Auftritt. Wird das Werk in einen Dienst
            // gesetzt, füllt rehearsal-autofill.php rückwärts die ChoirPiece-Slots der Proben.
            const rec = opts.archiveRecord || {};
            const v = rec.RehearsalsNeeded ?? '';
            return `<div class="${prefix}-field">
                <label>Rehearsals needed</label>
                <input type="number" id="dm-rehearsals-needed" data-db-key="RehearsalsNeeded" min="0" max="20" value="${escapeAttr(v)}" placeholder="e.g. 3 — auto-fills into rehearsals">
            </div>`;
        }

        case 'archive-hymnal': {
            const rec = opts.archiveRecord || {};
            const aData = opts.archiveData || {};
            return `<div class="${prefix}-field">
                <label>Hymnal</label>
                <select id="dm-hymnal" data-db-key="HymnalsID">${selectOpts(aData.hymnals || [], 'HymnalsID', 'Name', rec.HymnalsID)}</select>
            </div>`;
        }

        case 'archive-hymnal-number': {
            const rec = opts.archiveRecord || {};
            const hymnalNum = rec.HymnalNumber || rec['Hymnal Number'] || '';
            return `<div class="${prefix}-field small">
                <label>Number</label>
                <input type="text" id="dm-number" data-db-key="Hymnal Number" value="${escapeAttr(hymnalNum)}">
            </div>`;
        }

        case 'archive-tune': {
            const rec = opts.archiveRecord || {};
            const aData = opts.archiveData || {};
            const sortedTunes = [...(aData.tunes || [])].sort((a, b) =>
                String(a.Tune || '').localeCompare(String(b.Tune || ''), undefined, { sensitivity: 'base' }));
            return `<div class="${prefix}-field">
                <label>Tune Name</label>
                <div class="atune-select-row">
                    <select id="dm-tune" data-db-key="TunesID">${selectOpts(sortedTunes, 'TunesID', 'Tune', rec.TunesID)}</select>
                    <button type="button" class="atune-new-btn edit-only" id="dm-tune-new" title="Create new tune">+ New</button>
                </div>
            </div>`;
        }

        case 'archive-language': {
            const rec = opts.archiveRecord || {};
            const aData = opts.archiveData || {};
            return `<div class="${prefix}-field">
                <label>Language</label>
                <select id="dm-lang" data-db-key="LanguageID">${selectOpts(aData.language || [], 'LanguageID', 'Language', rec.LanguageID)}</select>
            </div>`;
        }

        // Tune-Auswahl über Lied- ODER Tune-Namen (sucht beides, setzt TunesID).
        case 'archive-tune-picker': {
            const rec = opts.archiveRecord || {};
            const aData = opts.archiveData || {};
            const tunes = aData.tunes || [];
            const tuneNameById = new Map(tunes.map(t => [String(t.id ?? t.TunesID ?? ''), (t.Tune || '')]));
            const list = [];
            for (const t of tunes) {
                const tid = String(t.id ?? t.TunesID ?? '');
                if (tid && (t.Tune || '').trim()) list.push({ t: tid, l: (t.Tune || '').toUpperCase(), g: 'Tune' });
            }
            for (const w of (worksData || [])) {
                if (String(getField(w, 'CategoryID')) !== '4') continue;
                const tid = String(getField(w, 'TunesID') || '');
                const title = getField(w, 'Title') || '';
                if (!tid || !title) continue;
                const tn = tuneNameById.get(tid) || '';
                list.push({ t: tid, l: title + (tn ? ' — ' + tn : ''), g: 'Hymn' });
            }
            list.sort((a, b) => a.l.localeCompare(b.l));
            const curId = String(getField(rec, 'TunesID') || '');
            const curName = curId ? (tuneNameById.get(curId) || '') : '';
            return `<div class="${prefix}-field atune-picker">
                <label>Hymn Tune — search by hymn or tune name</label>
                <div class="atune-wrap">
                    <input type="text" class="atune-search" placeholder="Type a hymn or tune name…" autocomplete="off" value="${escapeAttr(curName)}">
                    <input type="hidden" id="dm-tune" data-db-key="TunesID" value="${escapeAttr(curId)}">
                    <div class="atune-dropdown"></div>
                </div>
                <div class="atune-current">${curName ? 'Assigned tune: <strong>' + esc(curName) + '</strong>' : 'No tune assigned'}</div>
                <script type="application/json" class="atune-data">${JSON.stringify(list)}</script>
            </div>`;
        }

        // Read-only: alle Orgelwerke, die auf derselben Hymn Tune basieren (Master-Tune-Ansicht).
        case 'archive-tune-organ-works': {
            const rec = opts.archiveRecord || {};
            const tuneId = getField(rec, 'TunesID');
            if (!tuneId) return '';
            const organ = (worksData || []).filter(w =>
                String(getField(w, 'CategoryID')) === '2' &&
                String(getField(w, 'TunesID')) === String(tuneId)
            ).sort((a, b) => (getField(a, 'Title') || '').localeCompare(getField(b, 'Title') || ''));
            if (!organ.length) return '';
            const rows = organ.map(w => {
                const wid = String(getField(w, 'WorksID') || w.id || '');
                const title = esc(getField(w, 'Title') || 'Untitled');
                const comp = esc(getComposerName(getField(w, 'ComposerID')));
                const file = (filesData || []).find(f => String(f.WorksID) === wid);
                const link = file
                    ? `<a class="atune-organ-file" href="/src/server/download.php?worksId=${wid}&file=${encodeURIComponent(file.FilePath || file.FileName)}" target="_blank" rel="noopener" title="Open sheet music">📄</a>`
                    : '';
                return `<tr><td>${title}</td><td>${comp}</td><td>${link}</td></tr>`;
            }).join('');
            // Accordion (collapsed by default) — Titel per Layout-JSON überschreibbar
            return `<div class="${prefix}-field atune-organ-works">
                <details class="atune-organ-acc">
                    <summary>${escapeAttr(field.label || 'Organ Works on this Tune')}</summary>
                    <table class="atune-organ-table"><tbody>${rows}</tbody></table>
                </details>
            </div>`;
        }

        // Freitext-Besetzung (Works.Instruments, z. B. „Trumpet") — Organ +/Piano +; wird vom
        // Werk-Dialog nach Kategorie-Regel nachgeruestet (ModalArchiveCompletion.js).
        case 'archive-instruments-text': {
            const rec = opts.archiveRecord || {};
            return `<div class="${prefix}-field">
                <label>Instruments</label>
                <input type="text" id="dm-instruments" data-db-key="Instruments" value="${escapeAttr(rec.Instruments || '')}" placeholder="e.g. Trumpet">
            </div>`;
        }

        case 'archive-instrumentation': {
            // Works.Voicing — im Chor-Layout als „Voicing" (SATB …) beschriftet, sonst „Instrumentation"
            const rec = opts.archiveRecord || {};
            return `<div class="${prefix}-field">
                <label>${escapeAttr(field.label || 'Instrumentation')}</label>
                <input type="text" id="dm-instrumentation" data-db-key="Voicing" value="${escapeAttr(rec.Voicing || '')}"${field.placeholder ? ` placeholder="${escapeAttr(field.placeholder)}"` : ''}>
            </div>`;
        }

        case 'archive-jahreskreis': {
            // Works.Jahreskreis hält den Lesejahr-Zyklus (A/B/C) — NICHT die Kirchenjahreszeit.
            const rec = opts.archiveRecord || {};
            return `<div class="${prefix}-field">
                <label>${escapeAttr(field.label || 'Lectionary Cycle')}</label>
                <input type="text" id="dm-jahreskreis" data-db-key="Jahreskreis" value="${escapeAttr(rec.Jahreskreis || '')}">
            </div>`;
        }

        case 'archive-divider':
            return `<div class="${prefix}-divider"><span>${escapeAttr(field.label || '')}</span></div>`;

        case 'archive-verses':
            return `<div class="${prefix}-divider"><span>${escapeAttr(field.label || 'Verses')}</span></div>
            <div class="${prefix}-field ${prefix}-verses-field">
                <div class="${prefix}-verses">
                    <div id="dm-verses-editor"></div>
                </div>
            </div>`;

        case 'archive-alleluia-refrain': {
            const rec = opts.archiveRecord || {};
            const aData = opts.archiveData || {};
            // Die Alleluia-Rufe (Gemeinde) stehen in der eigenen Unterrubrik „Liturgy (Alleluia Refrain)".
            // Frueher war der Filter „alle Liturgy-Werke mit Alleluia-Tag" — der lief nach der
            // Aufteilung von Liturgy ins Leere, weil Kategorie 6 selbst keine Werke mehr traegt.
            // Jetzt IST die Rubrik der Filter: kein Tag noetig, ein neuer Ruf muss nur dort liegen.
            const respCat = (aData.category || []).find(c =>
                (c.Category || '').toLowerCase() === 'liturgy (alleluia refrain)'
            );
            const ALLELUIA_LIT_ID = 34;   // LiturgicalUse-ID "Alleluia" — nur noch fuer den Notnagel
            const hatAlleluiaTag = (w) => Array.isArray(w.LiturgicalUse)
                ? w.LiturgicalUse.map(Number).includes(ALLELUIA_LIT_ID)
                : (w.Tags || '').toUpperCase().includes('ALLELUIA');
            const liturgyWorks = (aData.works || []).filter(w => respCat
                ? String(w.CategoryID) === String(respCat.CategoryID ?? respCat.id)
                // Notnagel, falls die Rubrik fehlt (andere Installation, Umbenennung): wie
                // frueher ueber den Tag, aber ueber die ganze Liturgy-Familie statt nur Kat. 6.
                : (getCategoryIds('liturgy').includes(String(w.CategoryID)) && hatAlleluiaTag(w))
            ).sort((a, b) => (a.Title || '').localeCompare(b.Title || ''));
            const refrainOptions = liturgyWorks.map(w => ({
                id: w.WorksID || w.Id,
                name: w.Title || 'Untitled'
            }));
            const liturgyWorksJson = JSON.stringify(liturgyWorks.map(w => ({
                id: w.WorksID || w.Id,
                title: w.Title || 'Untitled',
                composerId: w.ComposerID,
                key: w.Key,
                duration: w.Duration
            })));
            return `<div class="${prefix}-field ${prefix}-refrain-field">
                <label>${escapeAttr(field.label || 'Alleluia Refrain')}</label>
                <div class="${prefix}-refrain-wrapper">
                    <input type="text" id="dm-alleluia-refrain-search" class="${prefix}-refrain-search" placeholder="Search refrain..." autocomplete="off">
                    <button type="button" class="${prefix}-refrain-eye" id="dm-refrain-eye" title="Preview PDF">\u{1F441}\uFE0F</button>
                    <input type="hidden" id="dm-alleluia-refrain" data-db-key="AlleluiaRefrain" value="${escapeAttr(rec.AlleluiaRefrain || '')}">
                    <div class="${prefix}-refrain-dropdown" id="dm-alleluia-refrain-dropdown">
                        ${refrainOptions.map(o => `<div class="${prefix}-refrain-option" data-id="${o.id}">${esc(o.name)}</div>`).join('')}
                    </div>
                    <div class="${prefix}-refrain-preview" id="dm-alleluia-refrain-preview"></div>
                </div>
                <script type="application/json" id="dm-alleluia-refrain-data">${liturgyWorksJson}</script>
            </div>`;
        }

        default:
            return `<div class="form-field" data-field="${field.id}"><em>Unknown field type: ${escapeAttr(field.type)}</em></div>`;
    }
}

function capitalize(str) {
    return str.charAt(0).toUpperCase() + str.slice(1);
}

// ============================================================
// POPULATE FIELDS
// ============================================================

// Rubrik-Abschnitte in der Werk-Auswahl: oben die Rubrik des Feldes, dann feste Reihenfolge.
const WORK_SECTION_ORDER = ['Choir', 'Ensemble', 'Hymn Tunes', 'Liturgy', 'Organ', 'Piano', 'Orchestra', 'Other'];
const SLOT_SECTION = { choir: 'Choir', ensemble: 'Ensemble', hymntune: 'Hymn Tunes', liturgy: 'Liturgy', psalm: 'Liturgy', alleluia: 'Liturgy', organ: 'Organ' };

/** Rubrik eines Werks aus dem Kategorienamen („Organ (Literature)" → Organ, „HymnTune" → Hymn Tunes). */
function workSection(w) {
    const cid = String(getField(w, 'CategoryID') || '');
    const c = (categoryData || []).find(x => String(getPk(x, 'CategoryID')) === cid);
    const name = String((c && (getField(c, 'Category') || c.Category)) || '').toLowerCase();
    if (name.startsWith('choir')) return 'Choir';
    if (name.startsWith('ensemble')) return 'Ensemble';
    if (name.startsWith('hymn')) return 'Hymn Tunes';
    if (name.startsWith('liturgy')) return 'Liturgy';
    if (name.startsWith('organ')) return 'Organ';
    if (name.startsWith('piano')) return 'Piano';
    if (name.startsWith('orchestra')) return 'Orchestra';
    return 'Other';
}

/** Stück aus einem Sammelband (ParentWorkID = immer der Band): „📚 Band · p. 98". */
function collectionHint(w) {
    const pid = getField(w, 'ParentWorkID');
    if (!pid) return '';
    const band = _worksById?.get(String(pid));
    const title = band ? String(getField(band, 'Title') || '') : '';
    const page = getField(w, 'PageStart');
    return title ? `📚 ${title}${page ? ` · p. ${page}` : ''}` : '';
}

function populateMusicSelects(layout) {
    const prefix = layout.prefix || 'dynamic';

    for (const section of layout.sections) {
        for (const field of (section.fields || [])) {
            if (field.type !== 'music-select') continue;

            const selId = `${prefix}Details${field.id}`;
            const sel = document.getElementById(selId);
            if (!sel) continue;

            // Determine dbKey from registry or field override
            const registryEntry = field.registryKey ? MUSIC_FIELD_REGISTRY[field.registryKey] : null;
            const dbKey = field.dbKey || registryEntry?.dbKey || field.registryKey || field.id;
            const category = field.overrides?.category || registryEntry?.category || 'all';

            let currentVal = getField(fullServiceRecord, dbKey);

            // Apply default if no value — also write to fullServiceRecord so
            // auto-save and PDF-for-Cantor pick up the default immediately.
            // 0 = Vorgabe bewusst entfernt (Nutzerwunsch 02.10.2026): bleibt leer, keine Vorgabe mehr.
            const clearedOnPurpose = currentVal === 0 || currentVal === '0';
            if (clearedOnPurpose) currentVal = '';
            else if (!currentVal && layout.defaults?.[field.id]) {
                currentVal = layout.defaults[field.id];
                fullServiceRecord[dbKey] = currentVal;
                _defaultedKeys.add(dbKey);
            }

            // Get filtered works
            const filtered = getFilteredWorks(field);

            // Ensure current/default value is always in the options list
            // (e.g. funeral defaults might not match tag filter otherwise)
            if (currentVal && !filtered.some(w => String(getField(w, 'WorksID')) === String(currentVal))) {
                const fallbackWork = worksData.find(w => String(getField(w, 'WorksID')) === String(currentVal));
                if (fallbackWork) filtered.push(fallbackWork);
            }

            // Gleiche Werkliste für dieses Feld schon gebaut? Dann das fertige HTML wiederverwenden (ohne Sortieren und
            // Gruppieren der ~22.000 Werke); die Auswahl setzt danach sel.value (13.11.2026).
            let _idSum = 0;
            for (const w of filtered) _idSum += Number(getPk(w, 'WorksID')) || 0;
            const _optKey = `${layout.name}|${field.id}|${category}|${field.overrides?.category || category}|${filtered.length}|${_idSum}`;
            const _optHit = _optionsHtmlCache.has(_optKey);

            // Gregorianische Schola-Gesänge (Kat „Gregorian Chant") aus der normalen Liste
            // herausnehmen — sie werden separat als Schola-Gruppe gerendert (Sonntag als
            // Überschrift, einzelne Gesänge als lesbare Untereinträge), unabhängig von der
            // Slot-Kategorie (choir/hymntune/alleluia …).
            const _gregCatIds = new Set(gregorianCategoryIds(categoryData));
            // Nur Stuecke eines Sonntags-Bands (Untereintrag) oder aus dem Graduale gehoeren in die
            // Schola-Gruppe. Einzelne Antiphonen (Upward, Luckner, Petrich …) liegen zwar auch in
            // „Liturgy (Communion)" usw., stehen aber in der normalen Liste — mit Komponist.
            const isGraduale = w => /graduale/i.test(getComposerName(getField(w, 'ComposerID')));
            const isGregChant = w => _gregCatIds.has(String(getField(w, 'CategoryID')))
                && (!!getField(w, 'ParentWorkID') || isGraduale(w));
            const scholaChants = _optHit ? [] : _gregCatIds.size ? filtered.filter(isGregChant) : [];
            const normal = _optHit ? [] : _gregCatIds.size ? filtered.filter(w => !isGregChant(w)) : filtered;

            // Hymnal (HymnTune) zuerst, danach alles andere — je alphabetisch. Hymn-Slots laden
            // per overrides.categories/includeByTag auch Chor- und Orgelwerke dazu; bei einer
            // Suche wie „All creat…" sollen die Hymnal-Treffer oben stehen. SearchableSelect
            // filtert in der Reihenfolge der <option>s, die Sortierung wirkt also auch dort.
            const _hymnCatIds = new Set(getCategoryIds('hymntune'));
            const isHymnalWork = w => _hymnCatIds.has(String(getField(w, 'CategoryID')));
            // Seit 30.09.2026 auch in Funeral/Wedding wie im Service-Fenster (Nutzerwunsch): Hymnal zuerst,
            // Hymnen als Gruppe „Titel + Tune“ mit Hymnal/Nummer, Rubriken. Die Auswahl selbst bleibt
            // dort auf die getaggten Stücke beschränkt (overrides.requireTag/tagFilter).
            const hymnalFirst = true;
            if (!_optHit) normal.sort((a, b) =>
                (hymnalFirst ? (isHymnalWork(b) ? 1 : 0) - (isHymnalWork(a) ? 1 : 0) : 0)
                || createWorkLabel(a, category).localeCompare(createWorkLabel(b, category))
            );

            // Gruppen im Dropdown. Zwei Modi:
            //   'hymntune' — HymnTunes mit gleichem Titel (Gross-/Kleinschreibung, Satzzeichen egal)
            //                und gleicher Tune bilden eine Gruppe, wie die Hymnal-Tabelle im Werk-
            //                Dialog (sameHymnEntries). Untereintraege zeigen Hymnal/Nummer/Tune.
            //   'liturgy'  — Mess-Saetze unter ihrem Ordinarium (Heritage Mass → Lord Have Mercy,
            //                Glory to God, Holy …). Ohne Hymnal-Metadaten, daher schlichte
            //                Titel-Zeilen (SearchableSelect rendert sie als .ss-sub-item).
            const effCategory = field.overrides?.category || category;
            const groupMode = (category === 'hymntune' || effCategory === 'hymntune') ? 'hymntune'
                            : (category === 'liturgy'  || effCategory === 'liturgy')  ? 'liturgy'
                            : null;
            // Rubrik-Abschnitte nur, wenn die Liste mehrere Rubriken mischt (nicht Funeral/Wedding,
            // nicht im Liturgie-Modus); die Rubrik des Feldes steht oben.
            const primarySection = SLOT_SECTION[effCategory] || SLOT_SECTION[category] || '';
            const sectionRank = name => name === primarySection ? -1 : WORK_SECTION_ORDER.indexOf(name);
            const useSections = hymnalFirst && groupMode !== 'liturgy'
                && new Set(normal.map(workSection)).size > 1;
            let optionsHtml = _optionsHtmlCache.get(_optKey);
            const _optCached = optionsHtml !== undefined;
            if (_optCached) {
                // aus dem Zwischenspeicher
            } else if (groupMode) {
                const groups = new Map();   // Gruppen-Key → [w]
                const groupLabels = new Map();   // Gruppen-Key → angezeigter Titel
                const flat   = [];           // Standalones ohne Gruppe
                const hymnTitleKey = t => String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
                    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
                for (const w of normal) {
                    const pid = getField(w, 'ParentWorkID');
                    // Werk-Listen: Stücke aus Sammelbänden einzeln mit Hinweis „📚 Band · Seite" statt
                    // unter dem Bandtitel gruppiert (sah aus wie Ausgaben desselben Werks). Nur der
                    // Liturgie-Modus hängt Mess-Sätze bewusst unter ihr Ordinarium.
                    if (useSections && groupMode === 'hymntune'
                        && (pid || _masterWorkIds?.has(String(getPk(w, 'WorksID'))))) {
                        flat.push(w);
                        continue;
                    }
                    if (pid) {
                        // Edition → unter Master-Gruppe
                        const master = _worksById?.get(String(pid));
                        const groupKey = master ? (getField(master, 'Title') || String(pid)) : String(pid);
                        if (!groups.has(groupKey)) groups.set(groupKey, []);
                        groups.get(groupKey).push(w);
                    } else {
                        const wid = getPk(w, 'WorksID');
                        const hasHymnalMeta = hymnalFirst && groupMode === 'hymntune' && isHymnalWork(w)
                            && (getField(w, 'HymnalsID') || getField(w, 'Number') || getField(w, 'Hymnal Number') || getField(w, 'TunesID'));
                        if (_masterWorkIds?.has(wid)) {
                            // Master mit Editionen → in eigene Gruppe als ersten Eintrag
                            const groupKey = getField(w, 'Title') || wid;
                            if (!groups.has(groupKey)) groups.set(groupKey, []);
                            groups.get(groupKey).unshift(w);
                        } else if (hasHymnalMeta) {
                            // Hymne → Gruppe „Titel + Tune", auch mit nur EINER Zeile, damit Hymnal,
                            // Nummer und Tune sichtbar sind. Ohne Tune bleibt jeder Eintrag fuer sich.
                            const tuneId = getField(w, 'TunesID');
                            const groupKey = tuneId
                                ? `hymn|${hymnTitleKey(getField(w, 'Title'))}|${tuneId}`
                                : `hymn|#${wid}`;
                            if (!groups.has(groupKey)) {
                                groups.set(groupKey, []);
                                groupLabels.set(groupKey, getField(w, 'Title') || wid);
                            }
                            groups.get(groupKey).push(w);
                        } else {
                            flat.push(w);
                        }
                    }
                }
                const mkOpt = w => {
                    const wid = getPk(w, 'WorksID'); if (!wid) return '';
                    const sel2 = String(currentVal) === wid ? ' selected' : '';
                    const dis = getField(w, 'Disliked') ? ' data-disliked="1"' : '';
                    // Hymnal/Tune-Metadaten gibt es nur bei Hymnen — Liturgie-Saetze bekommen
                    // nur das Disliked-Flag, sonst wuerde SearchableSelect leere Spalten rendern.
                    let dataAttrs = dis;
                    if (groupMode === 'hymntune') {
                        const hymnalId = getField(w, 'HymnalsID');
                        const hymnalName = hymnalId ? (_hymnalNameById?.get(String(hymnalId)) || '') : '';
                        // Tune nur fuer die Suche („Hyfrydol" findet die Gruppe), angezeigt wird sie nicht
                        const tuneName = getTuneName(getField(w, 'TunesID'));
                        const title = String(getField(w, 'Title') || '');
                        dataAttrs = ` data-title="${escapeAttr(title)}" data-hymnal="${escapeAttr(hymnalName)}" data-tune="${escapeAttr(tuneName)}"${dis}`;
                    }
                    // Master-Eintrag (Top-Level mit Editionen) mit ⭐ markieren — er steht als eigene
                    // Zeile in der Gruppe neben seinen Editionen.
                    const isMaster = !getField(w, 'ParentWorkID') && _masterWorkIds?.has(String(wid));
                    const flatBand = useSections && groupMode === 'hymntune' && isMaster;
                    const lbl = (isMaster && !flatBand ? '⭐ ' : '') + createWorkLabel(w, category);
                    const hint = flatBand ? '📚 Collection' : collectionHint(w);
                    if (useSections) dataAttrs += ` data-section="${escapeAttr(workSection(w))}"`;
                    if (hint) dataAttrs += ` data-hint="${escapeAttr(hint)}"`;
                    // Mess-Satz (Liturgie-Modus): geschlossen steht nur die Vertonung („Mass of Spirit and Grace")
                    if (groupMode === 'liturgy') {
                        const pw = getField(w, 'ParentWorkID') ? _worksById?.get(String(getField(w, 'ParentWorkID'))) : null;
                        const setting = pw ? String(getField(pw, 'Title') || '') : '';
                        if (setting) dataAttrs += ` data-closed="${escapeAttr(setting)}"`;
                    }
                    return `<option value="${wid}"${sel2}${dataAttrs}>${escapeAttr(lbl)}</option>`;
                };
                // Reihenfolge: Hymnal-Gruppen (Tune mit Editionen) → flache Hymnal-Titel →
                // flache Fremd-Einträge (Chor/Orgel) → deren Gruppen. Ohne diese Trennung
                // stünde ein flacher Chorsatz vor der Hymnal-Gruppe desselben Titels.
                const flatHymnHtml = flat.filter(isHymnalWork).map(mkOpt).join('');
                const flatRestHtml = flat.filter(w => !isHymnalWork(w)).map(mkOpt).join('');
                // SearchableSelect ordnet Zeilen ueber den Gruppen-Titel zu → Titel muessen eindeutig
                // sein. Gleicher Titel mit verschiedenen Tunes (z.B. „Gloria") → Tune anhaengen.
                const labelOf = key => groupLabels.get(key) || key;
                const labelCount = new Map();
                for (const key of groups.keys()) {
                    const lk = hymnTitleKey(labelOf(key));
                    labelCount.set(lk, (labelCount.get(lk) || 0) + 1);
                }
                const finalLabel = (key, works) => {
                    const label = labelOf(key);
                    if (!groupLabels.has(key) || labelCount.get(hymnTitleKey(label)) < 2) return label;
                    const w0 = works[0];
                    const tn = getTuneName(getField(w0, 'TunesID'));
                    if (tn) return `${label} (${tn})`;
                    // Ohne Tune: Hymnal unterscheidet, zur Not die Werk-ID
                    const hId = getField(w0, 'HymnalsID');
                    const hn = hId ? (_hymnalNameById?.get(String(hId)) || '') : '';
                    return `${label} (${hn || 'ID ' + getPk(w0, 'WorksID')})`;
                };
                let groupedHymnHtml = '';
                let groupedRestHtml = '';
                const bySection = new Map();   // Rubrik → { groups: html, flat: html }
                const sec = name => bySection.get(name) || bySection.set(name, { groups: '', flat: '' }).get(name);
                const labeled = [...groups.entries()].map(([key, works]) => [finalLabel(key, works), works]);
                for (const [groupTitle, works] of labeled.sort((a,b) => a[0].localeCompare(b[0]))) {
                    const badgeAttr = groupMode === 'liturgy' ? ' data-badge="parts"'
                                    : works.length === 1 ? ' data-badge="edition"' : '';
                    const secName = useSections ? workSection(works[0]) : '';
                    const secAttr = secName ? ` data-section="${escapeAttr(secName)}"` : '';
                    const groupHtml = `<optgroup label="${escapeAttr(groupTitle)}" data-count="${works.length}"${badgeAttr}${secAttr}>${works.map(mkOpt).join('')}</optgroup>`;
                    if (secName) sec(secName).groups += groupHtml;
                    if (works.some(isHymnalWork)) groupedHymnHtml += groupHtml;
                    else groupedRestHtml += groupHtml;
                }
                if (useSections) {
                    // Je Rubrik erst die Gruppen (Hymnen: Titel + Tune), dann die Einzelwerke
                    for (const w of flat) sec(workSection(w)).flat += mkOpt(w);
                    optionsHtml = [...bySection.keys()].sort((a, b) => sectionRank(a) - sectionRank(b))
                        .map(k => bySection.get(k).groups + bySection.get(k).flat).join('');
                } else {
                    optionsHtml = groupedHymnHtml + flatHymnHtml + flatRestHtml + groupedRestHtml;
                }
            } else {
                const list = useSections
                    ? [...normal].sort((a, b) => sectionRank(workSection(a)) - sectionRank(workSection(b))) : normal;   // stabil: alphabetisch bleibt
                optionsHtml = list.map(w => {
                    const worksId = getPk(w, 'WorksID'); if (!worksId) return '';
                    const selected = String(currentVal) === worksId ? 'selected' : '';
                    const dis = getField(w, 'Disliked') ? ' data-disliked="1"' : '';
                    // Hinweis: Sammelband + Seite; bei Hymnen das Gesangbuch (gleichnamige Lieder unterscheiden)
                    let hint = useSections ? collectionHint(w) : '';
                    if (useSections && !hint && isHymnalWork(w)) {
                        const hId = getField(w, 'HymnalsID');
                        const hn = hId ? (_hymnalNameById?.get(String(hId)) || '') : '';
                        const no = getField(w, 'Hymnal Number');
                        hint = hn ? `${hn}${no ? ` #${no}` : ''}` : '';
                    }
                    const extra = (useSections ? ` data-section="${escapeAttr(workSection(w))}"` : '')
                        + (hint ? ` data-hint="${escapeAttr(hint)}"` : '');
                    return `<option value="${worksId}" ${selected}${dis}${extra}>${escapeAttr(createWorkLabel(w, category))}</option>`;
                }).join('');
            }

            // Schola-Gruppe(n): gregorianische Proprien nach Sonntag (Parent-Titel) gruppiert,
            // Untereinträge = die einzelnen Gesänge (lesbar, ohne Hymnal/Tune-Layout). So sieht
            // der User einen Obereintrag (Sonntag) und darunter die Gesänge. Mehrere Tags pro
            // Slot möglich (z.B. Gradual + Communion).
            if (!_optCached && scholaChants.length) {
                const CHANT_ORDER = { introit: 1, graduale: 2, gradual: 2, alleluia: 3, offertory: 4, communion: 5 };
                const chantRank = w => CHANT_ORDER[String(getField(w, 'Tags') || '').trim().toLowerCase()] || 9;
                const sGroups = new Map();   // „🎼 Schola · <Sonntag>" → [w]
                for (const w of scholaChants) {
                    const pid = getField(w, 'ParentWorkID');
                    const master = pid ? _worksById?.get(String(pid)) : null;
                    const rawTitle = (master ? getField(master, 'Title') : getField(w, 'Title')) || '';
                    // Parent-Titel ist der reine Festname („21st Sunday in Ordinary Time"). Falls
                    // der Master-Lookup fehlschlägt, greift der Fallback auf den Kind-Titel — dann
                    // dessen Typ-Präfix („Introit — …") abschneiden.
                    const sunday = rawTitle.replace(/^[^—-]*[—-]\s*/, '').trim() || rawTitle || 'Schola';
                    const key = `\u{1F3BC} Schola · ${sunday}`;
                    if (!sGroups.has(key)) sGroups.set(key, []);
                    sGroups.get(key).push(w);
                }
                for (const [groupTitle, works] of sGroups) {
                    works.sort((a, b) => (chantRank(a) - chantRank(b))
                        || String(getField(a, 'Title') || '').localeCompare(String(getField(b, 'Title') || '')));
                    const opts = works.map(w => {
                        const wid = getPk(w, 'WorksID'); if (!wid) return '';
                        const sel2 = String(currentVal) === wid ? ' selected' : '';
                        // Nicht-gregorianische Propriums-Saetze (Rice, Walker …) mit Komponist
                        const comp = isGraduale(w) ? '' : getComposerNamesFromWork(w);
                        return `<option value="${wid}"${sel2}>${escapeAttr((getField(w, 'Title') || '') + (comp ? ` – ${comp}` : ''))}</option>`;
                    }).join('');
                    const scholaSec = useSections ? ' data-section="Gregorian Chant"' : '';
                    optionsHtml += `<optgroup label="${escapeAttr(groupTitle)}" data-count="${works.length}" data-badge="chants"${scholaSec}>${opts}</optgroup>`;
                }
            }

            if (!_optCached) _optionsHtmlCache.set(_optKey, optionsHtml.replace(/(<option value="[^"]*")\s?selected(?=[\s>])/g, '$1'));

            // Sentinel-Optionen ("— Spoken —"/"— Omitted —") für Mass-Parts ohne eigenes Werk.
            // In der Fastenzeit (inkl. Aschermittwoch) bietet das Closing-Hymn-Feld zusätzlich
            // „No Closing Hymn — Depart in silence / organ music".
            const _svcDatum = svcLiturgicalDate();   // Sa-Vorabendmesse → Sonntag
            const _isLent = _svcDatum ? liturgicalSeason(String(_svcDatum).slice(0, 10)) === 'LENT' : false;
            const _feastCode = _svcDatum ? LiturgicalCalendar.getFeastCodeForDate(String(_svcDatum).slice(0, 10)) : null;
            const sentinelOpts = getSentinelOptions(field.registryKey || field.id, { lent: _isLent, feast: _feastCode, instrumental: !!field.overrides?.instrumentalOption, noImprovisation: !!field.overrides?.noImprovisation, concert: Number(getField(fullServiceRecord || {}, 'Auswahl')) === 9, omitted: !!field.overrides?.omittedOption })
                .map(o => `<option value="${o.value}"${String(currentVal) === String(o.value) ? ' selected' : ''}>${o.label}</option>`)
                .join('');

            // Freitext-Slot (z. B. Prelude): -8 im Werk-Feld, der Text steht in freeTextDbKey.
            const freeText = field.freeTextDbKey ? String(getField(fullServiceRecord, field.freeTextDbKey) || '').trim() : '';
            const freeTextOpt = (freeText && String(currentVal) === String(FREE_TEXT_SENTINEL))
                ? `<option value="${FREE_TEXT_SENTINEL}" selected>${escapeAttr(freeText)}</option>` : '';

            sel.innerHTML = '<option value="">-- Select --</option>' + freeTextOpt + sentinelOpts + optionsHtml;
            if (_optCached && currentVal && Number(currentVal) > 0) sel.value = String(currentVal);

            // Sonntags-Vorauswahl (OLQA): Stuecke, die dem Anlass dieser Messe zugeordnet sind (selbst oder
            // ihr Sammelband), markieren — die Liste zeigt beim Reinklicken erst nur diese, Tippen sucht alles.
            // overrides.occCategories: nur Werke dieser Rubriken zaehlen (Communion → Liturgy (Communion) …)
            if (_occasionWorkIds && _occasionWorkIds.size) {
                const occCats = Array.isArray(field.overrides?.occCategories)
                    ? new Set(field.overrides.occCategories.flatMap(c => getCategoryIds(c)).map(String)) : null;
                for (const o of sel.options) {
                    if (!o.value) continue;
                    const w = _worksById?.get(String(o.value));
                    if (occCats && !(w && occCats.has(String(getField(w, 'CategoryID'))))) continue;
                    const pid = w ? String(getField(w, 'ParentWorkID') || '') : '';
                    if (_occasionWorkIds.has(String(o.value)) || (pid && _occasionWorkIds.has(pid))) o.dataset.occ = '1';
                }
            }

            // Nur-bei-Suche-Werke (overrides.searchAllCategories) markieren
            if (filtered._searchOnly?.size) {
                for (const o of sel.options) if (filtered._searchOnly.has(String(o.value))) o.dataset.searchOnly = '1';
            }

            // SearchableSelect
            if (!sel.dataset.searchable) {
                searchableInstances[field.id] = new SearchableSelect(sel,
                    field.freeTextDbKey ? { freeTextValue: String(FREE_TEXT_SENTINEL) } : {});
                sel.dataset.searchable = '1';
            } else {
                searchableInstances[field.id]?.refresh?.();
            }

            // Repertoire-Rotation: Hinweis „zuletzt gesungen…" (nur für rotierende Kategorien).
            // Bei Weddings/Funerals irrelevant (Statistik gilt da nicht) → unterdrücken.
            if (!layout.suppressMusicWarnings && ROTATION_CATEGORIES.has(category)) {
                renderRotationHint(sel, currentVal);
                if (!sel.dataset.rotHint) {
                    sel.dataset.rotHint = '1';
                    sel.addEventListener('change', () => renderRotationHint(sel, sel.value));
                }
            }
        }
    }
}

function populateGenericFields(layout) {
    const prefix = layout.prefix || 'dynamic';

    for (const section of layout.sections) {
        for (const field of (section.fields || [])) {
            if (field.type === 'music-select') continue;

            // time-pair has two elements with special IDs
            if (field.type === 'time-pair') {
                const vonEl = document.getElementById(`${prefix}DetailsVon${field.pairIndex}`);
                const bisEl = document.getElementById(`${prefix}DetailsBis${field.pairIndex}`);
                const vonVal = getField(fullServiceRecord, field.dbKeyVon || `ChoirVon${field.pairIndex}`) || '';
                const bisVal = getField(fullServiceRecord, field.dbKeyBis || `ChoirBis${field.pairIndex}`) || '';
                if (vonEl) {
                    if (!vonEl._usCtrl) vonEl._usCtrl = attachUsTimeInput(vonEl, { showPreview: false });
                    vonEl._usCtrl.setValue(vonVal || null);
                }
                if (bisEl) {
                    if (!bisEl._usCtrl) bisEl._usCtrl = attachUsTimeInput(bisEl, { showPreview: false });
                    bisEl._usCtrl.setValue(bisVal || null);
                }
                continue;
            }

            const elId = `${prefix}Details${field.id}`;
            const el = document.getElementById(elId);
            if (!el) continue;

            const dbKey = field.dbKey || field.id;
            const val = getField(fullServiceRecord, dbKey);

            switch (field.type) {
                case 'text':
                case 'readonly':
                    el.value = val || '';
                    break;
                case 'time':
                    if (!el._usCtrl) el._usCtrl = attachUsTimeInput(el);
                    el._usCtrl.setValue(val || null);
                    break;
                case 'textarea':
                    el.value = val || '';
                    break;
                case 'occasion-note':
                    loadOccasionNote(el, `${elId}Hint`);
                    break;
                case 'occasion-file':
                    loadOccasionFiles(el);
                    break;
                case 'checkbox':
                    el.checked = !!val;
                    break;
                case 'select':
                    el.value = val || '';
                    break;
                case 'dismissal': {
                    const kind = field.dismissalKind === 'ocia' ? 'ocia' : 'children';
                    const workDbKey = kind === 'ocia' ? 'OCIADismissalWorkID' : 'ChildrenDismissalWorkID';
                    const flagDbKey = kind === 'ocia' ? 'OCIADismissal'       : 'ChildrenDismissal';
                    // Element-ID matched mit dem Render: `${prefix}Details${field.id}`
                    const sel = document.getElementById(`${prefix}Details${field.id}`);
                    if (!sel) break;

                    // Stücke mit der passenden Markierung (Archiv → Liturgy (Dismissals): CLOW / OCIA).
                    // Fallback, solange der Werke-Cache die Markierung noch nicht kennt: Tag „dismissal".
                    const allWorks = worksData || [];
                    const flagKey = kind === 'ocia' ? 'DismissalOCIA' : 'DismissalCLOW';
                    let dismissalWorks = allWorks.filter(w => Number(getField(w, flagKey)) === 1);
                    if (!dismissalWorks.length && !allWorks.some(w => getField(w, 'DismissalCLOW') !== '' && getField(w, 'DismissalCLOW') !== undefined)) {
                        dismissalWorks = allWorks.filter(w => (getField(w, 'Tags') || '').toLowerCase().includes('dismissal'));
                    }
                    dismissalWorks.sort((a, b) => createWorkLabel(a, 'liturgy').localeCompare(createWorkLabel(b, 'liturgy')));

                    const currentVal = getField(fullServiceRecord, workDbKey);
                    // Raw-Lookup (ohne null→'' Konvertierung von getField), damit wir
                    // "nie gesetzt" (NULL/undefined) von "explizit No Dismissal" (0/false)
                    // unterscheiden können.
                    const flagRaw = fullServiceRecord?.fields?.[flagDbKey] ?? fullServiceRecord?.[flagDbKey];
                    const flagTouched = flagRaw !== null && flagRaw !== undefined && flagRaw !== '';

                    let valueToUse;
                    if (currentVal !== null && currentVal !== undefined && currentVal !== '') {
                        valueToUse = currentVal;
                    } else if (flagTouched) {
                        // User hat explizit "No Dismissal" gespeichert → „–" anzeigen
                        valueToUse = '0';
                    } else {
                        // Frischer Record → immer „No Dismissal" (OLQA 26.09.2026: kein vorgeschlagener Standard)
                        valueToUse = '';
                    }
                    // Aktuell gewähltes Stück immer anbieten (auch wenn es die Markierung verloren hat)
                    if (valueToUse && !dismissalWorks.some(w => String(w.WorksID || w.id) === String(valueToUse))) {
                        const cur = allWorks.find(w => String(w.WorksID || w.id) === String(valueToUse));
                        if (cur) dismissalWorks.unshift(cur);
                    }
                    // Wie die übrigen Musikfelder: Titel + Komponist, durchsuchbare Auswahl
                    // „–" = ausdrücklich keine Dismissal (wählbar wie ein Stück; leerer Wert = noch nicht entschieden)
                    sel.innerHTML = '<option value="">— No Dismissal —</option>'
                        + `<option value="0" ${String(valueToUse) === '0' ? 'selected' : ''}>–</option>`
                        + dismissalWorks.map(w => {
                            const wid = w.WorksID || w.id;
                            const isSel = String(valueToUse) === String(wid) ? 'selected' : '';
                            return `<option value="${wid}" ${isSel}>${escapeAttr(createWorkLabel(w, 'liturgy'))}</option>`;
                        }).join('');
                    if (!sel.dataset.searchable) {
                        searchableInstances[field.id] = new SearchableSelect(sel);
                        sel.dataset.searchable = '1';
                    } else {
                        searchableInstances[field.id]?.refresh?.();
                    }
                    break;
                }
            }
        }
    }
}

// ============================================================
// POPULATE READINGS SIDEBAR (auto-generated)
// ============================================================

function populateReadingsSidebar(prefix) {
    const l1 = document.getElementById(`${prefix}DetailsL1`);
    if (!l1) return; // no readings sidebar

    // The service's own copy of the readings (filled from the calendar when it was created)
    for (const { elId, dbKey } of READING_FIELDS) {
        const el = document.getElementById(`${prefix}Details${elId}`);
        if (el) el.value = getField(fullServiceRecord, dbKey) || '';
    }

    const readingNumber = document.getElementById(`${prefix}DetailsReadingNumber`);
    if (readingNumber) readingNumber.value = getField(fullServiceRecord, 'ReadingNumber') || '';

    // The verse of the service if it has one of its own, otherwise the one of the day
    const gospelVerse = document.getElementById(`${prefix}DetailsGospelVerse`);
    if (gospelVerse) gospelVerse.value = getField(fullServiceRecord, GOSPEL_VERSE_KEY) || _calendar?.verse || '';
    markChangedReadings(prefix);

    /* AI overview: the stored value. It is written by refreshOverviewForReadings (the button,
       leaving the readings, closing the dialog) and removed when a reading changes. */
    const aiSummary = document.getElementById(`${prefix}DetailsReadingsSummary`);
    if (aiSummary) {
        const summary = getField(fullServiceRecord, 'ReadingsSummary') || '';
        if (summary) { aiSummary.value = summary; aiSummary.placeholder = ''; }
    }
}

/** The readings the sidebar shows that are not what the calendar has for the day (Dienste keys). */
function changedReadings(prefix) {
    if (!_calendar?.readings) return [];
    const shown = {};
    for (const { elId, dbKey } of READING_FIELDS) {
        const el = document.getElementById(`${prefix}Details${elId}`);
        // A reading this layout does not show is not one that was changed here
        shown[dbKey] = el ? el.value : _calendar.readings[dbKey];
    }
    return readingsChanged(shown, _calendar.readings);
}

/** Marks the readings that differ from the calendar and offers the way back. */
function markChangedReadings(prefix) {
    const changed = changedReadings(prefix);
    for (const { elId, dbKey } of READING_FIELDS) {
        const el = document.getElementById(`${prefix}Details${elId}`);
        if (!el) continue;
        const differs = changed.includes(dbKey);
        el.classList.toggle('reading-changed', differs);
        el.title = differs ? `Calendar: ${_calendar.readings[dbKey] || 'none'}` : '';
    }
    const row = document.getElementById(`${prefix}ReadingsChanged`);
    const gospelVerse = document.getElementById(`${prefix}DetailsGospelVerse`);
    const ownVerse = !!gospelVerse && !!_calendar && ownGospelVerse(gospelVerse.value, _calendar.verse) !== null;
    if (row) row.hidden = isViewOnly || !(changed.length || ownVerse);
    if (gospelVerse) {
        gospelVerse.classList.toggle('reading-changed', ownVerse);
        gospelVerse.title = gospelVerseBelongsToDay(prefix)
            ? 'Saved in the liturgical calendar: applies to every service of this day'
            : 'Saved for this service only';
    }
}

/** Whose Gospel verse the dialog edits: the one of the day (calendar) or the service's own. */
function gospelVerseBelongsToDay(prefix) {
    return verseBelongsToDay({
        hasCalendar: !!_calendar,
        changedKeys: changedReadings(prefix),
        storedVerse: getField(fullServiceRecord, GOSPEL_VERSE_KEY),
    });
}

/**
 * Called by the readings-section behavior once it has found the calendar entry of the service's
 * day (null without one): the verse of the day is shown, changed readings are marked.
 */
function showCalendarReadings(prefix, entry, cycle) {
    _calendar = entry ? {
        id: entry.LiturgicalCalendarID || entry.id,
        cycle,
        verse: calendarGospelVerse(entry, cycle),
        readings: calendarReadings(entry, cycle),
    } : null;
    const gospelVerse = document.getElementById(`${prefix}DetailsGospelVerse`);
    if (gospelVerse && !getField(fullServiceRecord, GOSPEL_VERSE_KEY)) gospelVerse.value = _calendar?.verse || '';
    markChangedReadings(prefix);
}

/** Stores the verse of the day in the liturgical calendar (for the cycle of the service). Resolves to false when that failed. */
async function saveCalendarGospelVerse(verse) {
    const { id, cycle } = _calendar;
    const calendar = _calendar;
    try {
        const res = await fetch(`/api/db-proxy.php?table=LiturgicalCalendar&id=${id}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ fields: { [`GospelVerse_${cycle}`]: verse || null } })
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        calendar.verse = verse;
        // Update in-memory cache so next modal open gets fresh data
        const { PlanGenerator } = await import('/modules/Services/PlanGenerator.js');
        PlanGenerator.updateCachedGospelVerse(id, cycle, verse || null);
        notify.success('Gospel Verse saved for this day');
        return true;
    } catch (e) {
        logger.error('Failed to save Gospel Verse', e);
        notify.error('Failed to save Gospel Verse');
        return false;
    }
}

/**
 * Has the AI overview written again when the service's readings are no longer the ones it was
 * written for, or in any case with `force` (the button next to the overview). Runs after the
 * saves that are under way, so it sees what was stored. Resolves to 'unchanged', 'written',
 * 'cleared' (no new overview, the outdated one was removed) or 'failed'.
 */
function refreshOverviewForReadings(layout, force = false) {
    // A view-only dialog changes no readings, its button still writes the overview
    if ((isViewOnly && !force) || !currentService || !fullServiceRecord) return Promise.resolve('unchanged');
    const prefix = layout.prefix || 'dynamic';
    const serviceId = currentService.id;
    const record = fullServiceRecord;
    const overview = _overview;
    const asked = Date.now();
    const result = _overviewQueue.then(async () => {
        while (_inflightSaves.size) await Promise.allSettled([..._inflightSaves]);
        const readings = readingsSignature(record);
        const outdated = readings !== overview.readings;
        if (!outdated && !force) return 'unchanged';
        // Written for these readings since the button was clicked (by leaving the readings): that is the one
        if (!outdated && overview.writtenAt >= asked) return 'written';
        // Still the dialog of this service: show the progress and the result there
        const shown = () => record === fullServiceRecord && !_dialogReleased;
        const btn = () => (shown() ? document.getElementById(`${prefix}AiOverviewBtn`) : null);
        const area = () => (shown() ? document.getElementById(`${prefix}DetailsReadingsSummary`) : null);
        btn()?.classList.add('loading');
        let text = '';
        try {
            text = await generateReadingsOverview(serviceId, record);
        } catch (e) {
            logger.warn('[readings] AI overview not refreshed', e);
        }
        btn()?.classList.remove('loading');
        if (text) {
            overview.readings = readings;
            overview.writtenAt = Date.now();
            const el = area();
            if (el) el.value = text;
            return 'written';
        }
        // The overview of the same readings is still right, it stays
        if (!outdated) return 'failed';
        // Without a new one the old overview goes: it describes readings the service no longer has
        const cleared = await clearReadingsOverview(serviceId, record);
        if (!force) notify.warning('The readings changed, but the AI overview could not be written again.');
        // Neither written nor removed: tried again the next time the readings are left
        if (!cleared) return 'failed';
        overview.readings = readings;
        const el = area();
        if (el) el.value = '';
        return 'cleared';
    });
    _overviewQueue = result.catch(e => logger.warn('[readings] overview refresh failed', e));
    return result;
}

// ============================================================
// FIELD WARNINGS (yellow border for missing Psalm/Alleluia)
// ============================================================

/**
 * Resolve a FileTypes numeric ID to its type name (lowercase).
 */
function getFileTypeName(typeId) {
    if (!typeId) return '';
    if (!_fileTypeNameById) _resetLookupIndexes();
    return _fileTypeNameById.get(String(typeId)) || '';
}

/**
 * Check whether a Work has an uploaded file of a given type name.
 * O(1) durch Pre-Index in `_fileTypesByWorkId`.
 */
function workHasFileOfType(workId, typeName) {
    if (!_fileTypesByWorkId) _resetLookupIndexes();
    const set = _fileTypesByWorkId.get(String(workId));
    return !!(set && set.has(fileTypeKey(typeName)));
}

function applyFieldWarnings(layout) {
    // Bei Weddings/Funerals etc. irrelevant: keine gelbe Umrandung / „Missing verses/refrain"-Hinweise.
    if (layout.suppressMusicWarnings) return;
    const prefix = layout.prefix || 'dynamic';

    for (const section of layout.sections) {
        for (const field of (section.fields || [])) {
            if (field.type !== 'music-select') continue;
            const regKey = (field.registryKey || '').toLowerCase();
            if (regKey !== 'psalm' && regKey !== 'alleluia') continue;

            const selId = `${prefix}Details${field.id}`;
            const sel = document.getElementById(selId);
            if (!sel) continue;

            const row = sel.closest('.music-field-row');
            if (!row) continue;

            const visibleInput = row.querySelector('.searchable-select-input') || sel;

            // Clean up old state
            visibleInput.classList.remove('warning');
            row.querySelector('.field-warning-hint')?.remove();
            const oldEditBtn = row.querySelector('.edit-verses-btn');
            if (oldEditBtn) oldEditBtn.remove();
            // Restore preview button visibility
            const previewBtn = row.querySelector('.preview-btn');
            if (previewBtn) previewBtn.style.display = '';

            const workId = sel.value;
            const hasValue = !!workId;
            let showWarning = false;
            let hintText = '';
            let showEditBtn = false;

            if (regKey === 'psalm') {
                // === PSALM WARNING RULES ===
                // Yellow border disappears ONLY when ALL of these are true:
                //   1. A psalm melody is selected
                //   2. The selected work has a "Cantor" upload
                //   3. The selected work has a "Melodie" upload
                //   4. The selected work has Verses text
                // Otherwise: yellow + hints about what's missing
                if (!hasValue) {
                    const psalmTextEl = document.getElementById(`${prefix}DetailsPsalmText`);
                    const hasPsalmText = !!(psalmTextEl && psalmTextEl.value.trim());
                    if (!hasPsalmText) {
                        showWarning = true;
                        hintText = 'No melody linked & no psalm text';
                    }
                } else {
                    const work = _worksById?.get(String(workId)) || worksData.find(w => String(getField(w, 'WorksID')) === String(workId));
                    const hasVerses = !!(work && (getField(work, 'Verses') || '').replace(/<[^>]*>/g, '').trim());
                    // Octavo (Chorsatz mit Cantor-Teil) ersetzt die Cantor-PDF gleichwertig (26.09.2026, OLQA)
                    const hasCantor = workHasFileOfType(workId, 'cantor') || workHasFileOfType(workId, 'octavo');
                    const hasMelodie = workHasFileOfType(workId, 'melodie');

                    const missing = [];
                    if (!hasVerses) missing.push('verses');
                    if (!hasCantor) missing.push('Cantor PDF');
                    if (!hasMelodie) missing.push('Melody PDF');

                    if (missing.length > 0) {
                        showWarning = true;
                        hintText = 'Missing: ' + missing.join(', ');
                        showEditBtn = true;
                    }
                }
            } else if (regKey === 'alleluia') {
                // === ALLELUIA WARNING RULES ===
                // Yellow border disappears ONLY when ALL of these are true:
                //   1. An alleluia melody is selected
                //   2. The selected work has an AlleluiaRefrain assigned
                //   3. The selected work has a "Cantor" upload — ein Octavo (Chorsatz mit Cantor-Teil)
                //      ersetzt ihn gleichwertig (Nutzerwunsch 26.09.2026, OLQA)
                // Leeres Feld = noch nichts gewaehlt → kein Hinweis (Nutzerwunsch 25.09.2026, OLQA);
                // gewarnt wird nur, wenn ein Stueck gewaehlt ist und ihm etwas fehlt.
                if (hasValue) {
                    const work = _worksById?.get(String(workId)) || worksData.find(w => String(getField(w, 'WorksID')) === String(workId));
                    const hasRefrain = !!(work && getField(work, 'AlleluiaRefrain'));
                    const hasCantor = workHasFileOfType(workId, 'cantor') || workHasFileOfType(workId, 'octavo');

                    const missing = [];
                    if (!hasRefrain) missing.push('Alleluia Refrain');
                    if (!hasCantor) missing.push('Cantor PDF');

                    if (missing.length > 0) {
                        showWarning = true;
                        hintText = 'Missing: ' + missing.join(', ');
                        showEditBtn = true;
                    }
                }
            }

            if (showWarning) {
                visibleInput.classList.add('warning');
                const hint = document.createElement('div');
                hint.className = 'field-warning-hint';
                hint.textContent = hintText;
                row.appendChild(hint);
            }

            if (showEditBtn && hasValue) {
                appendEditBtn(row, workId, regKey, layout);
            }
        }
    }
}

function appendEditBtn(row, workId, regKey, layout) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'edit-verses-btn';
    btn.title = regKey === 'psalm' ? 'Edit psalm details' : 'Edit alleluia details';
    btn.textContent = '✏️';
    btn.onclick = async (e) => {
        e.stopPropagation();
        const layoutName = regKey === 'psalm' ? 'archive-psalm' : 'archive-alleluia';
        const archiveLayout = await loadLayout(layoutName);
        if (archiveLayout) {
            await showArchiveDetail(archiveLayout, workId, { editMode: true });
        }
        await refreshWorksAndWarnings(layout);
    };
    const previewDiv = row.querySelector('.field-with-preview');
    if (previewDiv) {
        const previewBtn = previewDiv.querySelector('.preview-btn');
        if (previewBtn) {
            previewDiv.insertBefore(btn, previewBtn);
            previewBtn.style.display = 'none'; // Hide eye when pencil shows
        } else {
            previewDiv.appendChild(btn);
        }
    } else {
        row.appendChild(btn);
    }
}

async function refreshWorksAndWarnings(layout) {
    try {
        const [works, composers, files] = await Promise.all([
            dataService.load('Works'),
            dataService.load('Composer'),
            dataService.load('Files')
        ]);
        worksData = works || [];
        composerData = composers || [];
        filesData = files || [];
    } catch (e) {
        logger.error('Failed to refresh data for warnings', e);
    }
    // Lookup-Indizes (v. a. _worksById) neu bauen — sonst liest applyFieldWarnings die ALTE
    // Werk-Version (ohne frisch hinzugefügte Verses/AlleluiaRefrain) → Warnung bliebe „missing".
    _resetLookupIndexes();
    populateMusicSelects(layout);
    // populateMusicSelects fuellt aus dem Master-Datensatz — bei gewaehlter Nebenmesse deren Werte wieder zeigen
    document.getElementById(DIALOG_ID)?._wkRefresh?.();
    applyFieldWarnings(layout);
}

// ============================================================
// SAVE LOGIC
// ============================================================

/* Saves are tracked so the dialog is only emptied after running saves are done
   (they still read fields after their first await, e.g. saveOccasionNotes).

   The form is read right here, when the save is asked for. Sending waits for the saves before
   it: each one compares with what the one before has stored, so two quick changes (blur, then
   Save) do not both send the first field. */
function saveServiceDetail(layout, silent = false) {
    if (!currentService || !fullServiceRecord || isViewOnly) return Promise.resolve();
    // Emptied dialog: every field would read as missing → nothing sensible to save (time-pairs would become null).
    if (_dialogReleased) return Promise.resolve();

    const job = {
        fields: collectServiceFields(layout), serviceId: currentService.id, seq: ++_jobSeq,
        wkDirty: document.getElementById(DIALOG_ID)?._wkDirty ? new Set(document.getElementById(DIALOG_ID)._wkDirty) : null,
        base: _formBase, record: fullServiceRecord, stored: _storedValues, givenUp: _givenUp,
    };
    const p = _saveQueue.then(() => sendServiceDetail(layout, job, silent));
    _saveQueue = p.catch(() => {});
    _inflightSaves.add(p);
    const done = () => _inflightSaves.delete(p);
    p.then(done, done);
    return p;
}

/**
 * Label of the service-dialog field stored under `dbKey`, and how to show one of its values
 * (a piece by its name instead of its id), for the question in src/core/save-conflict.js.
 */
function describeServiceField(layout, dbKey) {
    const prefix = layout.prefix || 'dynamic';
    const text = v => (v === null || v === undefined ? '' : String(v));
    const fromSelect = el => v => {
        if (v === null || v === undefined || v === '') return '';
        const opt = [...(el?.options || [])].find(o => o.value === String(v));
        return opt ? opt.textContent.trim() : (_worksById?.get(String(v)) ? getField(_worksById.get(String(v)), 'Title') : `#${v}`);
    };
    for (const section of layout.sections) {
        for (const field of (section.fields || [])) {
            const label = field.label || MUSIC_FIELD_REGISTRY[field.registryKey]?.label || field.id;
            if (field.type === 'time-pair') {
                if (dbKey === (field.dbKeyVon || `ChoirVon${field.pairIndex}`)) return { label: `${label} (from)`, show: text };
                if (dbKey === (field.dbKeyBis || `ChoirBis${field.pairIndex}`)) return { label: `${label} (to)`, show: text };
                continue;
            }
            const el = document.getElementById(`${prefix}Details${field.id}`);
            if (field.type === 'dismissal') {
                const kind = field.dismissalKind === 'ocia' ? 'OCIA' : 'Children';
                if (dbKey === `${kind}DismissalWorkID`) return { label, show: fromSelect(el) };
                if (dbKey === `${kind}Dismissal`) return { label: `${label} (on/off)`, show: v => (v ? 'Yes' : 'No') };
                continue;
            }
            const key = field.dbKey || MUSIC_FIELD_REGISTRY[field.registryKey]?.dbKey || field.id;
            if (field.freeTextDbKey === dbKey) return { label: `${label} (text)`, show: text };
            if (key !== dbKey) continue;
            if (field.type === 'checkbox') return { label, show: v => (v ? 'Yes' : 'No') };
            if (el?.tagName === 'SELECT') return { label, show: fromSelect(el) };
            return { label, show: text };
        }
    }
    if (dbKey === 'ReadingNumber') return { label: 'Reading number', show: text };
    if (dbKey === GOSPEL_VERSE_KEY) return { label: 'Gospel Verse', show: text };
    const reading = READING_FIELDS.find(f => f.dbKey === dbKey);
    if (reading) return { label: reading.label, show: text };
    return { label: dbKey, show: text };
}

/** Reads every field of the service dialog that is stored on the service (Dienste). */
function collectServiceFields(layout) {
    const prefix = layout.prefix || 'dynamic';
    const fields = {};

    for (const section of layout.sections) {
        for (const field of (section.fields || [])) {
            if (field.type === 'spacer' || field.type === 'behavior-button') continue;

            // time-pair saves two DB keys from two separate elements
            if (field.type === 'time-pair') {
                const vonEl = document.getElementById(`${prefix}DetailsVon${field.pairIndex}`);
                const bisEl = document.getElementById(`${prefix}DetailsBis${field.pairIndex}`);
                const dbKeyVon = field.dbKeyVon || `ChoirVon${field.pairIndex}`;
                const dbKeyBis = field.dbKeyBis || `ChoirBis${field.pairIndex}`;
                fields[dbKeyVon] = vonEl?._usCtrl?.getValue() || null;
                fields[dbKeyBis] = bisEl?._usCtrl?.getValue() || null;
                continue;
            }

            const elId = `${prefix}Details${field.id}`;
            const el = document.getElementById(elId);
            if (!el) continue;

            const registryEntry = field.registryKey ? MUSIC_FIELD_REGISTRY[field.registryKey] : null;
            const dbKey = field.dbKey || registryEntry?.dbKey || field.id;

            switch (field.type) {
                case 'music-select':
                    // Feld mit Vorgabe (Funeral/Wedding) leer gespeichert → 0 merken, sonst setzte
                    // das nächste Öffnen die Vorgabe wieder ein.
                    fields[dbKey] = el.value ? Number(el.value)
                        : (layout.defaults?.[field.id] && (isSentinelValue(layout.defaults[field.id]) || _worksById?.get(String(layout.defaults[field.id]))) ? 0 : null);
                    // Freitext-Slot: Text in die eigene Spalte, sonst dort leeren.
                    if (field.freeTextDbKey) {
                        const txt = el.value === String(FREE_TEXT_SENTINEL) ? (el.selectedOptions[0]?.textContent || '').trim() : '';
                        fields[field.freeTextDbKey] = txt || null;
                        if (!txt && fields[dbKey] === FREE_TEXT_SENTINEL) fields[dbKey] = null;
                    }
                    break;
                case 'checkbox':
                    fields[dbKey] = el.checked || false;
                    break;
                case 'text':
                case 'textarea':
                case 'select':
                    fields[dbKey] = el.value || null;
                    break;
                case 'occasion-note':
                    // NICHT in Dienste speichern — geht anlass-gebunden in OccasionNotes (s. unten).
                    break;
                case 'occasion-file':
                    // Anhänge werden sofort hoch-/runtergeladen (occasion-files.php) — nichts beim Speichern.
                    break;
                case 'time':
                    fields[dbKey] = el._usCtrl?.getValue() || null;
                    break;
                case 'readonly':
                    // Don't save readonly fields
                    break;
                case 'dismissal': {
                    // Single-Select-Verhalten: Toggle wird implizit aus Selection gesetzt.
                    const kind = field.dismissalKind === 'ocia' ? 'ocia' : 'children';
                    const flagDbKey = kind === 'ocia' ? 'OCIADismissal'       : 'ChildrenDismissal';
                    const workDbKey = kind === 'ocia' ? 'OCIADismissalWorkID' : 'ChildrenDismissalWorkID';
                    const sel = document.getElementById(`${prefix}Details${field.id}`);
                    const n = Number(sel?.value);
                    const wid = n > 0 ? n : null;          // „–" (0) oder leer = keine Dismissal
                    fields[workDbKey] = wid;
                    fields[flagDbKey] = !!wid;  // implizit: Stück gewählt = Dismissal findet statt
                    break;
                }
            }
        }
    }

    // Save auto-generated readings sidebar fields
    for (const { elId, dbKey } of READING_FIELDS) {
        const el = document.getElementById(`${prefix}Details${elId}`);
        if (el) fields[dbKey] = el.value.trim() || null;
    }
    const readingNumber = document.getElementById(`${prefix}DetailsReadingNumber`);
    if (readingNumber) fields['ReadingNumber'] = readingNumber.value || null;
    /* Only a verse of its own is stored on the service. The verse of the day stays in the
       calendar, also while a change to it is on its way there or was refused. */
    const gospelVerse = document.getElementById(`${prefix}DetailsGospelVerse`);
    if (gospelVerse) {
        fields[GOSPEL_VERSE_KEY] = gospelVerseBelongsToDay(prefix)
            ? null : ownGospelVerse(gospelVerse.value, _calendar?.verse ?? '');
    }

    // Save WarmUp field (auto-included with choir-multiselect behavior)
    const warmUpEl = document.getElementById(`${prefix}DetailsWarmUp`);
    if (warmUpEl) fields['WarmUp'] = warmUpEl._usCtrl?.getValue() || null;

    // Dress Rehearsal: der Titel zieht mit — „Church Choir Rehearsal" ⇄ „Church Choir Dress Rehearsal",
    // ohne „Rehearsal" im Titel wird „Dress Rehearsal" vorangestellt. So zeigen Kalender-Feed, Mails
    // und Year Calendar den wichtigen Termin ohne Sonderlogik.
    if ('DressRehearsal' in fields) {
        const cur = String(fields.Feast ?? currentService.Feast ?? currentService.fields?.Feast ?? currentService.feast ?? '').trim();
        let next = cur;
        if (fields.DressRehearsal && !/dress rehearsal/i.test(cur)) {
            next = /\bRehearsal\b/i.test(cur) ? cur.replace(/\bRehearsal\b(?!.*\bRehearsal\b)/i, 'Dress Rehearsal') : `Dress Rehearsal${cur ? ' ' + cur : ''}`;
        } else if (!fields.DressRehearsal && /dress rehearsal/i.test(cur)) {
            next = /^dress rehearsal\s+(?!$)/i.test(cur) && !/\bRehearsal\b/i.test(cur.replace(/^dress rehearsal/i, ''))
                ? cur.replace(/^dress rehearsal\s+/i, '')
                : cur.replace(/\bDress Rehearsal\b/i, 'Rehearsal');
        }
        if (next !== cur) fields.Feast = next;
    }

    return fields;
}

async function sendServiceDetail(layout, job, silent = false) {
    const prefix = layout.prefix || 'dynamic';
    const { fields, serviceId } = job;
    // OLQA-Wochenende: Musik der gewaehlten Nicht-Master-Messe + Chorstuecke gehen an DIESE Messe
    // (wkSplitFields nimmt diese Schluessel aus `fields` heraus und vergleicht selbst mit dem Gezeigten)
    const wkOwn = wkSplitFields(layout, fields, job.wkDirty);
    // Only what the form shows differently than when it was filled (or last saved): a field
    // nobody touched here is not written back, so it cannot undo someone else's change.
    const changed = changedFields(fields, job.base);
    /* A value this user gave up in favour of someone else's (see below) may still sit in a save
       that was read from the form before that decision: it is not sent after all. */
    const stillGivenUp = key => job.seq <= job.givenUp[key].upTo && sameFormValue(fields[key], job.givenUp[key].value);
    for (const key of Object.keys(job.givenUp)) {
        if (key in changed && stillGivenUp(key)) delete changed[key];
    }

    try {
        if (Object.keys(changed).length) {
            /* The save names the values the form was filled with. If someone else has changed
               one of these fields since, nothing is written and the user decides whose value
               stays (src/core/save-conflict.js). */
            const outcome = await saveChangedFields({
                table: 'Dienste', id: serviceId, changed, stored: job.stored,
                describe: key => describeServiceField(layout, key),
                whoIs: email => nameForEmail(dataService, email),
            });
            if (outcome.gone) {
                dataService.removeLocalRecord('Dienste', serviceId);
                notify.warning('This service has been deleted by someone else. Your change could not be saved.');
                const dlg = document.getElementById(DIALOG_ID);
                if (dlg && job.base === _formBase) modalManager.close(dlg);
                if (typeof window.rerenderServices === 'function') window.rerenderServices();
                return false;
            }
            if (outcome.cancelled) {
                notify.warning('Not saved. Your changes are still in the form.');
                return false;
            }
            for (const key of Object.keys(changed)) if (!(key in outcome.saved)) delete changed[key];
            if (job.base) Object.assign(job.base, changed);

            /* A changed reading takes the AI overview written for the old readings with it, right
               away: the new one is only written once the readings are left
               (refreshOverviewForReadings), and the page may be gone before that. */
            if (READING_FIELDS.some(f => f.dbKey in changed) && getField(job.record, 'ReadingsSummary')
                && await clearReadingsOverview(serviceId, job.record)) {
                // No overview for any readings now: also one changed back gets a new one
                if (job.record === fullServiceRecord) _overview.readings = null;
                if (job.base === _formBase && !_dialogReleased) {
                    const overviewEl = document.getElementById(`${prefix}DetailsReadingsSummary`);
                    if (overviewEl) overviewEl.value = '';
                }
            }

            const taken = Object.keys(outcome.taken);
            if (taken.length && job.base) {
                for (const key of taken) {
                    // Every save read so far, this one and those still waiting, was read before the decision
                    job.givenUp[key] = { value: fields[key], upTo: _jobSeq };
                    job.record[key] = outcome.taken[key];
                }
                /* The readings that were saved are the record's now. The sidebar is filled from
                   the record below, and would otherwise show the earlier ones again (Reset to
                   calendar with one reading taken from someone else), for the next save to store. */
                for (const key of [...READING_FIELDS.map(f => f.dbKey), GOSPEL_VERSE_KEY]) {
                    if (key in changed) job.record[key] = changed[key];
                }
                // Still the same dialog: show the values that stay, and start from them
                if (job.base === _formBase && !_dialogReleased) {
                    populateMusicSelects(layout);
                    document.getElementById(DIALOG_ID)?._wkRefresh?.();   // Nebenmesse: deren Werte, nicht die des Masters
                    populateGenericFields(layout);
                    populateReadingsSidebar(prefix);
                    applyFieldWarnings(layout);
                    const shown = collectServiceFields(layout);
                    for (const key of taken) job.base[key] = shown[key];
                }
            }
        }

        // Probenplaner: NEU gesetzte Werke erkennen (vor dem Mergen der fields).
        // Hochzeiten/Beerdigungen nie: dort wird kein Stück in die Chorproben eingetragen (Nutzerwunsch 02.10.2026).
        // A piece this user gave up in a conflict was not set: there the record already has the value that stays.
        // Die Chorprobe selbst (layout 'choir') auch nicht: ein Stück dort raus- oder reinnehmen betrifft nur
        // diese Probe — kein „Remove from rehearsals?" und keine Rückwärts-Eintragung (Nutzerwunsch 10.10.2026).
        const noRehearsals = ['wedding', 'funeral', 'choir'].includes(layout?.name);
        const plan = noRehearsals ? null : collectAutofillCandidates({ ...fields, ...Object.fromEntries(
            Object.keys(job.givenUp).filter(stillGivenUp).map(k => [k, job.record[k] ?? null])) });

        dataService.updateLocalRecord('Dienste', serviceId, changed);
        Object.assign(job.record, changed);

        if (wkOwn) await wkSaveOwn(wkOwn);
        document.getElementById(DIALOG_ID)?._wkRefresh?.();

        // Festtags-Notiz separat speichern (anlass-gebunden in OccasionNotes, nicht am Dienst).
        await saveOccasionNotes(layout, prefix);

        if (plan) scheduleRehearsalAutofill(plan, serviceId);

        if (!silent) notify.success('Changes saved');

        if (typeof window.rerenderServices === 'function') {
            window.rerenderServices();
        }
        return true;
    } catch (error) {
        logger.error('ModalLayoutRenderer: Save failed', error);
        notify.error(`Save failed: ${error.message}`);
        return false;
    }
}

/**
 * Probenplaner: Rückwärts-Eintragung in Chorproben (Server prüft RehearsalsNeeded erneut).
 * ready = Probenanzahl hinterlegt → direkt; ask = Chorwerk ohne Anzahl → fragen + speichern.
 * Mehrere probende Chöre im Dienst → EINMAL fragen, für welchen Chor geprobt wird.
 */
function scheduleRehearsalAutofill(plan, serviceId) {
    if (plan.ready.length || plan.ask.length) {
        (async () => {
            const labels = [...plan.ready.map(id => getField(_worksById?.get(String(id)), 'Title')), ...plan.ask.map(a => a.label)].filter(Boolean);
            const choirIds = await pickRehearsalChoirs(serviceId, labels.join(', '));
            if (choirIds === null) return;                // „Don't schedule"
            if (plan.ready.length) await runRehearsalAutofill(plan.ready, choirIds, serviceId);
            if (plan.ask.length)   await askThenAutofill(plan.ask, choirIds, serviceId);
        })();
    }
    if (plan.remove?.length) runRehearsalCleanup(plan.remove);
}

/**
 * Removes the SearchableSelect wrappers of the current dialog: their dropdowns live on
 * <body> and their scroll/resize listeners on window, so dropping the reference is not enough.
 */
function destroySearchableInstances() {
    for (const inst of Object.values(searchableInstances)) {
        try { inst?.destroy?.(); } catch (e) { logger.warn('SearchableSelect destroy failed', e); }
    }
    searchableInstances = {};
}

/**
 * Empties the service dialog some time after it was closed. Each music field holds the full
 * work list as <option>s (tens of thousands in total), which otherwise stay in memory until
 * the next service is opened.
 */
function scheduleDialogRelease(dlg) {
    const seq = _dialogSeq;
    setTimeout(async () => {
        while (_inflightSaves.size) await Promise.allSettled([..._inflightSaves]);
        if (seq !== _dialogSeq || dlg.classList.contains('modal-active')) return;
        destroySearchableInstances();
        dlg.innerHTML = '';
        _dialogReleased = true;
    }, DIALOG_RELEASE_DELAY_MS);
}

/** Lädt die anlass-gebundene Notiz (OccasionNotes) in das occasion-note-Textarea. */
async function loadOccasionNote(el, hintId) {
    if (!el || !currentService?.id) return;
    const hint = hintId ? document.getElementById(hintId) : null;
    try {
        const res = await fetch(`/api/occasion-notes.php?dienste_id=${encodeURIComponent(currentService.id)}`, { credentials: 'same-origin' });
        const d = await res.json();
        if (d.supported) {
            el.value = d.notes || '';
            el.dataset.supported = 'true';
            const tag = d.label ? `Applies to: ${d.label} — every year` : 'Applies every year';
            el.placeholder = tag;                 // erscheint im leeren Feld
            if (hint) hint.textContent = tag;
        } else {
            el.value = '';
            el.dataset.supported = 'false';
            el.placeholder = 'No liturgical occasion can be derived for this service.';
            if (hint) hint.textContent = '';
        }
    } catch (e) {
        logger.warn('OccasionNote load failed', e);
        el.dataset.supported = 'false';
    }
}

/** Styles des „Anhänge"-Modals per JS injizieren (unabhängig vom evtl. gecachten Stylesheet). */
function ensureOccFilesStyle() {
    if (document.getElementById('occ-files-modal-css')) return;
    const s = document.createElement('style');
    s.id = 'occ-files-modal-css';
    s.textContent = `
    .occ-files-modal .occ-modal-box{width:820px;max-width:100%;max-height:calc(100vh - 16px);max-height:calc(100dvh - 16px);display:flex;flex-direction:column;background:var(--page-bg,#F2F2F7);color:var(--navy,#1E3A5F);border:1px solid var(--hairline,rgba(0,0,0,.08));border-radius:var(--radius-card,12px);overflow:hidden;box-shadow:0 18px 48px rgba(0,0,0,.28)}
    .occ-files-modal .occ-modal-hd{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-shrink:0;padding:14px 18px;background:var(--card-bg,#fff);border-bottom:1px solid var(--hairline,rgba(0,0,0,.08))}
    .occ-files-modal .occ-modal-hd-txt{display:flex;flex-direction:column;gap:2px;min-width:0}
    .occ-files-modal .occ-modal-title{font-size:var(--fs-headline,17px);font-weight:var(--fw-headline,600);color:var(--navy,#1E3A5F);line-height:1.2}
    .occ-files-modal .occ-modal-sub{font-size:var(--fs-caption,12px);color:var(--slate,#475569);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    /* Schließen-Kreuz exakt wie im Service-Modal (.close-btn): heller roter Grund, rotes
       Kreuz — dieselben Tokens, damit beide Fenster nie auseinanderlaufen. */
    .occ-files-modal .occ-modal-x{flex-shrink:0;width:32px;height:32px;display:flex;align-items:center;justify-content:center;background:var(--nested-bg,#F7F7FA);border:none;border-radius:50%;font-size:20px;line-height:1;cursor:pointer;color:var(--slate,#475569);padding:0;transition:all .2s}
    .occ-files-modal .occ-modal-x:hover{background:var(--color-error-bg,rgba(220,38,38,.10));color:var(--red,#DC2626)}
    .occ-files-modal .occ-modal-bd{padding:14px 18px 18px;overflow-y:auto}
    .occ-files-modal .occasion-files{display:flex;flex-direction:column;gap:12px}
    /* Karten unter den erzeugten Noten (auto-fit, eine Karte nimmt die volle Breite ein). */
    .occ-files-modal .occf-row{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:12px;align-items:start}
    .occ-files-modal .occasion-files.occf-busy{opacity:.5;pointer-events:none}
    .occ-files-modal .occf-group{background:var(--card-bg,#fff);border:1px solid var(--hairline,rgba(0,0,0,.08));border-radius:var(--radius-nested,10px);overflow:hidden}
    .occ-files-modal .occf-group-hd{display:flex;align-items:center;gap:8px;padding:12px var(--pad-content,16px) 0}
    .occ-files-modal .occf-group-title{font-size:var(--fs-caption2,11px);font-weight:var(--fw-caption2,600);letter-spacing:.5px;text-transform:uppercase;color:var(--slate,#475569)}
    .occ-files-modal .occf-count{margin-left:auto;flex-shrink:0;font-size:11px;font-weight:600;color:var(--slate,#475569);background:var(--nested-bg,#F7F7FA);border:1px solid var(--hairline,rgba(0,0,0,.08));border-radius:var(--radius-pill,9999px);padding:1px 8px}
    .occ-files-modal .occf-hint{font-size:var(--fs-caption,12px);color:var(--slate,#475569);padding:6px var(--pad-content,16px) 0;line-height:1.4}
    /* Ein durchgehender Innenabstand (16px) für Überschrift, Hinweis, Zeilen und Dropzone.
       Keine Linie unter der Überschrift — die Zeilen sollen nicht daran kleben. Trennlinien
       nur ZWISCHEN den Zeilen, dadurch enden sie nicht an der gerundeten Kartenkante. */
    .occ-files-modal .occf-list{display:flex;flex-direction:column;padding:10px var(--pad-content,16px) 14px}
    .occ-files-modal .occf-item{display:flex;align-items:center;gap:10px;padding:11px 0}
    .occ-files-modal .occf-item + .occf-item{border-top:1px solid var(--hairline,rgba(0,0,0,.08))}
    .occ-files-modal .occf-item:hover .occf-name{color:var(--brand-gold)}
    .occ-files-modal .occf-ic{font-size:15px;flex-shrink:0;width:18px;text-align:center;opacity:.85}
    .occ-files-modal .occf-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--navy,#1E3A5F);text-decoration:none;font-size:13.5px;font-weight:500}
    .occ-files-modal .occf-name:hover{color:var(--brand-gold);text-decoration:underline}
    .occ-files-modal .occf-size{font-size:11px;color:var(--slate,#475569);white-space:nowrap;font-variant-numeric:tabular-nums;padding-left:4px}
    .occ-files-modal .occf-del{background:none;border:none;color:#94a3b8;cursor:pointer;font-size:13px;line-height:1;padding:4px 6px;border-radius:var(--radius-chip,8px);flex-shrink:0;opacity:0;transition:opacity .12s ease,background .12s ease,color .12s ease}
    .occ-files-modal .occf-item:hover .occf-del,.occ-files-modal .occf-del:focus-visible{opacity:1}
    .occ-files-modal .occf-del:hover{color:#fff;background:var(--red,#DC2626)}
    .occ-files-modal .occf-empty{display:flex;align-items:center;gap:8px;padding:10px var(--pad-content,16px) 14px;font-size:13px;color:var(--slate,#475569)}
    .occ-files-modal .occf-empty-ic{font-size:15px;opacity:.6;flex-shrink:0}
    .occ-files-modal .occf-drop{display:flex;align-items:center;justify-content:center;gap:10px;margin:0 var(--pad-content,16px) var(--pad-content,16px);padding:14px;cursor:pointer;border:1px dashed rgba(0,0,0,.18);border-radius:var(--radius-nested,10px);color:var(--slate,#475569);font-size:12.5px;transition:all .15s ease}
    .occ-files-modal .occf-drop:hover,.occ-files-modal .occf-drop:focus-visible{border-color:var(--brand-gold);background:var(--brand-gold-12,rgb(var(--brand-rgb) / .12));color:var(--navy,#1E3A5F);outline:none}
    .occ-files-modal .occf-drop.drag{border-style:solid;border-color:var(--brand-gold);background:var(--brand-gold-18,rgb(var(--brand-rgb) / .18));color:var(--navy,#1E3A5F)}
    .occ-files-modal .occf-drop-ic{font-size:16px;line-height:1;color:var(--brand-gold);flex-shrink:0}
    .occ-files-modal .occf-drop-txt{line-height:1.35}
    .occ-files-modal .occf-drop.uploading{cursor:default;pointer-events:none;border-style:solid;border-color:var(--brand-gold);background:var(--brand-gold-12,rgb(var(--brand-rgb) / .12))}
    .occ-files-modal .occf-drop.uploading .occf-drop-ic,.occ-files-modal .occf-drop.uploading .occf-drop-txt{display:none}
    .occ-files-modal .occf-prog{display:flex;flex-direction:column;gap:6px;width:100%}
    .occ-files-modal .occf-prog-name{font-size:12px;color:var(--navy,#1E3A5F);font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .occ-files-modal .occf-prog-track{height:6px;border-radius:3px;background:rgba(0,0,0,.08);overflow:hidden}
    .occ-files-modal .occf-prog-bar{height:100%;width:var(--p,0%);border-radius:3px;background:var(--brand-gold);transition:width .15s ease}
    .occ-files-modal .occf-prog-pct{font-size:11px;color:var(--slate,#475569);text-align:right}
    .occ-files-modal .occf-wk-list{display:grid;grid-template-columns:repeat(auto-fit,minmax(420px,1fr));gap:10px;padding:10px var(--pad-content,16px) 14px;align-items:start}
    .occ-files-modal .occf-wk{border:1px solid var(--hairline,rgba(0,0,0,.08));border-radius:var(--radius-nested,10px);padding:8px 12px;display:flex;flex-direction:column;gap:6px}
    .occ-files-modal .occf-wk.cur{border-color:var(--brand-gold);box-shadow:0 0 0 1px var(--brand-gold) inset}
    .occ-files-modal .occf-wk-hd{display:flex;align-items:center;gap:8px;min-width:0}
    .occ-files-modal .occf-wk-letter{flex-shrink:0;width:22px;height:22px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:700;color:#fff;background:var(--navy,#1E3A5F)}
    .occ-files-modal .occf-wk-masses{font-weight:600;font-size:13.5px;color:var(--navy,#1E3A5F);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .occ-files-modal .occf-wk-this{margin-left:auto;flex-shrink:0;font-size:11px;font-weight:600;color:var(--navy,#1E3A5F);background:var(--brand-gold-18,rgb(var(--brand-rgb) / .18));border-radius:var(--radius-pill,9999px);padding:1px 8px}
    .occ-files-modal .occf-wk-row{display:flex;flex-wrap:wrap;align-items:center;gap:6px}
    .occ-files-modal .occf-wk-lbl{font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--slate,#475569);margin-right:2px}
    .occ-files-modal .occf-chip{display:inline-flex;align-items:center;gap:6px;padding:5px 10px;border:1px solid var(--hairline,rgba(0,0,0,.12));border-radius:var(--radius-chip,8px);background:var(--nested-bg,#F7F7FA);color:var(--navy,#1E3A5F);text-decoration:none;font-size:13px;font-weight:500}
    .occ-files-modal .occf-chip:hover{border-color:var(--brand-gold);color:var(--brand-gold)}
    .occ-files-modal .occf-wk-none{font-size:12.5px;color:var(--slate,#475569)}
    .occ-files-modal .occf-wk-marks{display:flex;flex-direction:column;gap:2px;font-size:12px;color:var(--slate,#475569)}
    .occ-files-modal .occf-wk-marks em{font-style:normal;font-weight:600;color:var(--red,#DC2626)}
    @media (max-width:880px){.occ-files-modal .occ-modal-box{width:100%}}`;
    document.head.appendChild(s);
}

/** Alle Mappen der Wochenend-Übersicht (so viele Chips, wie das Modal zeigt) — null ohne Übersicht. */
function weekendScoreCount(weekend) {
    if (!weekend?.groups?.length) return null;
    return weekend.groups.reduce((n, g) => n
        + [g.scores?.cantor, g.scores?.organist].filter(Boolean).length
        + (g.oneanddone || []).filter(c => c.score).length
        + (g.choirPackages || []).filter(c => c.score).length
        + (g.choirPackages || []).filter(c => c.guest).length, 0);
}

/** Wochenend-Übersicht der Mappen (OLQA) — null außerhalb eines Wochenendes oder bei Fehlern. */
function loadWeekendOverview() {
    return import('/modale/ServiceMailHelper.js')
        .then(m => m.loadWeekendScoresOverview?.(fullServiceRecord || currentService, buildMusicFieldsFromLayout(currentLayout)))
        .catch(e => { logger.warn('Weekend scores overview failed', e); return null; });
}

/**
 * Footer-Button: nur Büroklammer, mit „(N)" = was das Anhänge-Modal zeigt: alle Mappen des
 * Wochenendes (bzw. die eigenen PDFs) und wiederkehrende Anhänge.
 */
export async function refreshOccBtnCount(btn) {
    if (!btn || !currentService?.id) return;
    // Alte Zahl stehen lassen, bis die neue da ist (das Zählen holt die Mappen aller Messen des
    // Wochenendes und kann dauern). Nur das Ergebnis des letzten Aufrufs zählt.
    const seq = btn._occSeq = (btn._occSeq || 0) + 1;
    try {
        const [d, weekend] = await Promise.all([
            fetch(`/api/occasion-files.php?dienste_id=${encodeURIComponent(currentService.id)}`, { credentials: 'same-origin' }).then(r => r.json()),
            loadWeekendOverview(),
        ]);
        const scores = weekendScoreCount(weekend) ?? (d.serviceScores || []).length;
        const n = (d.supported ? (d.files || []).length : 0) + scores;
        if (seq !== btn._occSeq) return;
        btn.innerHTML = n > 0 ? `📎 (${n})` : '📎';
        btn.title = n > 0 ? `${n} attachment(s) — sheet music & recurring occasion files` : 'Attachments';
    } catch (e) { /* Büroklammer bleibt */ }
}

/** Öffnet das „Anhänge"-Modal (über dem Dienst-Modal) mit Liste + Upload für den Anlass. */
function openOccasionFilesModal(triggerBtn = null) {
    ensureOccFilesStyle();
    // Untertitel = die Kopfzeile des Dienst-Modals (Datum • Uhrzeit), damit klar ist,
    // zu welchem Gottesdienst die Anhänge gehören.
    const occSubtitle = [
        document.querySelector('.dynamic-layout-dialog .header-date')?.textContent?.trim(),
        document.querySelector('.dynamic-layout-dialog .header-time')?.textContent?.trim()
    ].filter(Boolean).join(' · ');
    const wrap = document.createElement('div');
    wrap.className = 'occ-files-modal';
    // Kritische Overlay-/Zentrier-Styles inline → unabhängig vom (evtl. gecachten) Stylesheet.
    wrap.style.cssText = 'position:fixed;inset:0;display:flex;align-items:center;justify-content:center;padding:8px 20px;';
    wrap.innerHTML = `
        <div class="occ-modal-box">
            <div class="occ-modal-hd">
                <div class="occ-modal-hd-txt">
                    <span class="occ-modal-title">Attachments</span>
                    ${occSubtitle ? `<span class="occ-modal-sub">${escapeAttr(occSubtitle)}</span>` : ''}
                </div>
                <button type="button" class="occ-modal-x" aria-label="Close">&times;</button>
            </div>
            <div class="occ-modal-bd"><div class="occasion-files"></div></div>
        </div>`;
    document.body.appendChild(wrap);
    const filesEl = wrap.querySelector('.occasion-files');
    const close = () => modalManager.close(wrap);
    wrap.addEventListener('click', e => { if (e.target === wrap) close(); });
    wrap.querySelector('.occ-modal-x').onclick = close;
    // anchorToPrevious:false → nicht auf die Fläche des Service-Modals begrenzen, sondern die
    // volle Fensterhöhe nutzen; sonst muss man in den Anhängen scrollen.
    modalManager.open(wrap, { closeOnBackdrop: true, closeOnEsc: true, anchorToPrevious: false, onClose: el => { el.remove(); refreshOccBtnCount(triggerBtn); } });
    loadOccasionFiles(filesEl);
}

// ============================================================
// PROBENPLANER (Rückwärts-Eintragung in Chorproben)
// ============================================================

/**
 * Aus den zu speichernden fields die NEU gesetzten Werke für den Probenplaner ziehen.
 * Liefert { ready, ask }:
 *   ready — Werke mit hinterlegter RehearsalsNeeded > 0 → direkt rückwärts eintragen.
 *   ask   — Choir-Anthem ohne hinterlegte Probenanzahl → erst nachfragen, am Werk speichern.
 * RehearsalsNeeded === 0 (explizit „keine Proben") → ignorieren.
 */
function collectAutofillCandidates(fields, base = fullServiceRecord) {
    const ready = [], ask = [], remove = [];
    const realWork = (v) => v && !isSentinelValue(v) && parseInt(v) > 0;
    // Nur CHOR-Werke landen je in einer Chorprobe → nur deren Entfernen soll den
    // „Remove from rehearsals?"-Dialog auslösen. Orgel/Hymnen/Psalmen nie.
    const choirCatId = String(getCategoryId('choir') || '');
    const isChoirWork = (w) => choirCatId && String(getField(w, 'CategoryID')) === choirCatId;

    // Werke, die im Service NACH dem Speichern noch irgendwo in einem Music-Slot stehen
    // → deren Proben NICHT räumen (Werk nur aus einem Slot entfernt, woanders noch gesetzt).
    const stillPresent = new Set();
    for (const key of MUSIC_SLOT_KEYS) {
        const v = (key in fields) ? fields[key] : getField(base, key);
        if (realWork(v)) stillPresent.add(String(v));
    }

    for (const key of MUSIC_SLOT_KEYS) {
        if (!(key in fields)) continue;
        const newVal = fields[key];
        const oldVal = getField(base, key);
        if (String(oldVal || '') === String(newVal || '')) continue;   // unverändert

        // Entfernt/getauscht: alter echter Werk-Wert, der jetzt nicht mehr im Service steht.
        // Nur Chor-Werke berücksichtigen (nur die werden in Chorproben gespeichert).
        if (realWork(oldVal) && !stillPresent.has(String(oldVal)) && !remove.some(r => r.workId === String(oldVal))) {
            const oldWork = _worksById?.get(String(oldVal)) || (worksData || []).find(w => getPk(w, 'WorksID') === String(oldVal));
            if (isChoirWork(oldWork)) remove.push({ workId: String(oldVal), label: getField(oldWork, 'Title') || '' });
        }

        if (!newVal || isSentinelValue(newVal)) continue;
        const work = _worksById?.get(String(newVal)) || (worksData || []).find(w => getPk(w, 'WorksID') === String(newVal));
        // One-and-Done-Werke gehören dem One-and-Done-Choir, der NICHT probt → weder Proben
        // eintragen (ready) noch nach der Probenanzahl fragen (ask).
        if (Number(getField(work, 'OneAndDone')) === 1) continue;
        const needed = parseInt(getField(work, 'RehearsalsNeeded'));
        if (Number.isFinite(needed) && needed > 0) {
            if (!ready.includes(newVal)) ready.push(newVal);
        } else if (!Number.isFinite(needed) && isChoirWork(work)) {
            // Chorwerk OHNE hinterlegte Probenanzahl → nachfragen, egal in welchem Slot (Introit,
            // Offertory, ChoirPiece1..7 …). Orgel/Hymnen/Psalmen sind
            // keine Chorwerke und lösen die Frage daher nicht aus.
            if (!ask.some(a => a.workId === newVal)) ask.push({ workId: newVal, label: getField(work, 'Title') || '' });
        }
    }
    return { ready, ask, remove };
}

/**
 * Für Anthem-Stücke ohne Probenanzahl: fragen → am Werk speichern (RehearsalsNeeded) → rückwärts
 * in die Proben eintragen. Das Speichern sorgt dafür, dass es beim nächsten Mal automatisch läuft.
 */
async function askThenAutofill(items, choirIds, serviceId) {
    for (const it of items) {
        const count = await _promptRehearsalCount({ label: it.label || 'This piece' });
        if (!count) continue;                                 // Abbruch → nichts speichern
        try {
            await fetch(`/api/db-proxy.php?table=Works&id=${encodeURIComponent(it.workId)}`, {
                method: 'PUT', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
                body: JSON.stringify({ fields: { RehearsalsNeeded: count } })
            });
            dataService.updateLocalRecord('Works', it.workId, { RehearsalsNeeded: count });
        } catch (e) { logger.warn('[RehearsalPlan] RehearsalsNeeded speichern fehlgeschlagen', e); }
        await runRehearsalAutofill([it.workId], choirIds, serviceId);   // Endpoint liest RehearsalsNeeded frisch
    }
}

/**
 * Entferntes/getauschtes Chorwerk wieder aus den Proben rausnehmen (action: 'remove').
 * Fragt vorher per Confirm nach; bei Bestätigung räumt der Endpoint die Slots im Fenster
 * (Kollisions-Schutz für andere Messen serverseitig).
 */
async function runRehearsalCleanup(items) {
    if (!items?.length) return;
    const names = items.map(i => `"${i.label || 'this piece'}"`).join(', ');
    const ok = await confirm({
        title: 'Remove from rehearsals?',
        message: `${names} ${items.length > 1 ? 'were' : 'was'} removed from this service. Also remove ${items.length > 1 ? 'them' : 'it'} from the upcoming choir rehearsals?`,
        confirmText: 'Remove from rehearsals',
        cancelText: 'Keep in rehearsals',
        danger: true
    });
    if (!ok) return;

    const fmtD = (d) => { const [y, m, dd] = String(d).split('-'); return `${m}/${dd}`; };
    for (const it of items) {
        try {
            const r = await fetch('/api/rehearsal-autofill.php', {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
                body: JSON.stringify({ action: 'remove', dienst_id: currentService.id, work_id: parseInt(it.workId) })
            });
            const d = await r.json().catch(() => ({}));
            if (!r.ok || d.error) throw new Error(d.error || `HTTP ${r.status}`);
            if (d.removed?.length) {
                const dates = [...new Set(d.removed.map(x => fmtD(x.date)))];
                notify.info(`🗑 "${d.work}" removed from ${dates.length} rehearsal(s): ${dates.join(', ')}`);
                dataService.load('Dienste', true).catch(() => {});   // Proben-Slots im Cache aktualisieren
            }
        } catch (e) {
            logger.warn('[RehearsalCleanup] failed', e);
            notify.error('Rehearsal cleanup failed: ' + e.message);
        }
    }
}

/**
 * Ruft rehearsal-autofill.php je Werk auf und meldet das Ergebnis (fire-and-forget).
 * choirIds: gewählte Ziel-Chöre (pickRehearsalChoirs) — undefined = Server entscheidet.
 */
async function runRehearsalAutofill(workIds, choirIds, serviceId = currentService.id) {
    const fmtD = (d) => { const [y, m, dd] = String(d).split('-'); return `${m}/${dd}`; };
    for (const wid of workIds) {
        try {
            const r = await fetch('/api/rehearsal-autofill.php', {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
                body: JSON.stringify({ dienst_id: serviceId, work_id: parseInt(wid), ...(choirIds?.length ? { choir_ids: choirIds } : {}) })
            });
            const d = await r.json().catch(() => ({}));
            if (!r.ok || d.error) throw new Error(d.error || `HTTP ${r.status}`);
            if (d.skipped) continue;
            if (d.filled?.length) {
                notify.success(`🎵 "${d.work}" added to ${d.filled.length} rehearsal(s): ${d.filled.map(f => fmtD(f.date)).join(', ')}`);
                dataService.load('Dienste', true).catch(() => {});   // Proben-Slots im Cache aktualisieren
            }
            if (d.short > 0) {
                notify.warning(`⚠ "${d.work}": only ${d.satisfied}/${d.needed} rehearsals available before the date.`);
            }
        } catch (e) {
            logger.warn('[RehearsalAutofill] failed', e);
            notify.error('Rehearsal autofill failed: ' + e.message);
        }
    }
}

/** Festtags-Anhänge (PDF) eines Dienstes laden — anlass-gebunden, jährlich wiederkehrend. */
async function loadOccasionFiles(el) {
    if (!el || !currentService?.id) return;
    el.dataset.serviceId = currentService.id;
    try {
        // OLQA-Wochenende: Mappen aller Messen als Uebersicht (ServiceMailHelper.loadWeekendScoresOverview)
        const weekendP = loadWeekendOverview();
        const [res, weekend] = await Promise.all([
            fetch(`/api/occasion-files.php?dienste_id=${encodeURIComponent(currentService.id)}`, { credentials: 'same-origin' }),
            weekendP,
        ]);
        const d = await res.json();
        el.dataset.occasionKey = d.occasion_key || '';
        const curMass = document.getElementById(DIALOG_ID)?.dataset.wkMassId || String(currentService.id);
        renderOccasionFiles(el, d.supported ? (d.files || []) : [], d.label || '', d.serviceScores || [], d.supported !== false, weekend, curMass);
    } catch (e) {
        logger.warn('OccasionFiles load failed', e);
        el.innerHTML = `<div class="occf-empty">Could not load attachments.</div>`;
    }
}

function fmtOccBytes(n) {
    n = +n || 0;
    if (n < 1024) return n + ' B';
    if (n < 1048576) return (n / 1024).toFixed(0) + ' KB';
    return (n / 1048576).toFixed(1) + ' MB';
}

/**
 * OLQA-Wochenende: je Mappen-Gruppe (Einheit) eine Karte — Messen, Kantor-/Organisten-Mappe,
 * Choir-Mappen je Ensemble-Messe, markierte Stuecke („ONLY …"). Die geoeffnete Messe ist markiert.
 */
function weekendScoresHtml(wk, curMass) {
    const chip = (sc, ic, text) => sc
        ? `<a class="occf-chip" href="${escapeAttr(sc.url)}" target="_blank" rel="noopener" title="${escapeAttr(sc.title || text)}">
               <span>${ic}</span><span class="occf-chip-txt">${escapeAttr(text)}</span><span class="occf-size">${fmtOccBytes(sc.bytes)}</span></a>`
        : '';
    const cards = wk.groups.map((g, i) => {
        const isCur = g.ids.includes(String(curMass));
        const main = chip(g.scores.cantor, '🎼', 'Cantor') + chip(g.scores.organist, '🎹', 'Organist');
        const seen = new Set();   // gleiche Markierung aus Kantor- und Choir-Mappe nur einmal
        const marks = () => [...g.marks, ...choirMarks].filter(m => { const k = m.title + m.note; if (seen.has(k)) return false; seen.add(k); return true; });
        const od = g.oneanddone.map(c => chip(c.score, '🎶', `One & Done ${c.label}`)).join('');
        // Musiker-Mappen je Messe (16.11.2026): Übersicht zuerst, dann je Musiker
        const parts = (g.parts || []).map(p => {
            const sorted = [...p.scores].sort((a, b) => (a.title === 'Parts overview' ? -1 : b.title === 'Parts overview' ? 1 : 0));
            return `<div class="occf-wk-row"><span class="occf-wk-masses" style="align-self:center">🎺 ${escapeAttr(p.label)}</span>${sorted.map(sc =>
                sc.title === 'Parts overview' ? chip(sc, '📊', 'Overview') : chip(sc, '🎺', sc.title.replace(/^Part - /, ''))).join('')}</div>`;
        }).join('');
        const none = !main && !od && !(g.choirPackages || []).some(c => c.score);
        // Choir-Mappen dieser Einheit (je Chor/Ensemble oder zusammengefasst) — in derselben Reihe wie Cantor/Organist
        const choir = (g.choirPackages || []).filter(c => c.score).map(c => chip(c.score, '🎶', c.label)).join('')
            + (g.choirPackages || []).filter(c => c.guest).map(c => chip(c.guest, '🎤', 'Guest Singer')).join('');
        const choirMarks = (g.choirPackages || []).flatMap(c => c.marks);
        return `<div class="occf-wk${isCur ? ' cur' : ''}">
                <div class="occf-wk-hd">
                    <span class="occf-wk-letter">${String.fromCharCode(65 + i)}</span>
                    <span class="occf-wk-masses">${escapeAttr(g.label)}</span>
                    ${isCur ? '<span class="occf-wk-this">this Mass</span>' : ''}
                </div>
                ${main || choir ? `<div class="occf-wk-row">${main}${choir}</div>` : ''}
                ${od ? `<div class="occf-wk-row">${od}</div>` : ''}
                ${parts}
                ${none ? '<div class="occf-wk-none">Not generated yet — use \u201ePDF for Musicians\u201c or \u201eGenerate PDFs\u201c.</div>' : ''}
                ${(() => { const ms = marks(); return ms.length ? `<div class="occf-wk-marks">${ms.map(m => `<span><strong>${escapeAttr(m.title)}</strong> <em>${escapeAttr(m.note)}</em></span>`).join('')}</div>` : ''; })()}
            </div>`;
    }).join('');
    return `
        <div class="occf-group">
            <div class="occf-group-hd">
                <span class="occf-group-title">Generated sheet music${wk.title ? ` \u00b7 ${escapeAttr(wk.title)}` : ''}</span>
                <span class="occf-count">${wk.groups.length} unit${wk.groups.length === 1 ? '' : 's'}</span>
            </div>
            <div class="occf-hint">One package per group of Masses with the same music &middot; pieces marked <em>ONLY</em> carry a red box on the page</div>
            <div class="occf-wk-list">${cards}</div>
        </div>`;
}

function renderOccasionFiles(el, files, label, serviceScores = [], occasionSupported = true, weekend = null, curMass = '') {
    // Gruppe 1: generierte Rollen-PDFs (nur diese Messe) — read-only, via „PDF for Musicians" erzeugt.
    const ROLE_LABEL = { cantor: 'Cantor — melody', choir: 'Choir — choral parts', organist: 'Organist — complete (incl. processional/recessional)', oneanddone: 'One & Done Choir — like organist, without prelude/postlude', guest: 'Guest Singer — choir folder + mass parts + choir pieces', all: 'All' };
    let generatedHtml = '';
    if (weekend?.groups?.length) {
        generatedHtml = weekendScoresHtml(weekend, curMass);
    } else if (serviceScores.length) {
        const items = serviceScores.map(s => `<div class="occf-item">
                <span class="occf-ic">🎼</span>
                <a href="${escapeAttr(s.url)}" target="_blank" rel="noopener" class="occf-name" title="${escapeAttr(s.title)}">${escapeAttr(s.role === 'parts' ? s.title : (ROLE_LABEL[s.role] || s.role))}</a>
                <span class="occf-size">${fmtOccBytes(s.bytes)}</span>
            </div>`).join('');
        generatedHtml = `
            <div class="occf-group">
                <div class="occf-group-hd">
                    <span class="occf-group-title">Generated sheet music</span>
                    <span class="occf-count">${serviceScores.length}</span>
                </div>
                <div class="occf-hint">Created by &ldquo;PDF for Musicians&rdquo; or &ldquo;Generate PDFs&rdquo; &middot; this service only</div>
                <div class="occf-list">${items}</div>
            </div>`;
    }

    // Gruppe 2: jährlich wiederkehrende Anlass-Anhänge (mit Upload) — nur wenn ein Anlass ableitbar ist.
    const tag = label ? `Appears every year · ${label}` : 'Appears every year on this occasion';
    const list = files.length
        ? files.map(f => `<div class="occf-item" data-id="${f.id}">
                <span class="occf-ic">📄</span>
                <a href="${escapeAttr(f.url)}" target="_blank" rel="noopener" class="occf-name" title="${escapeAttr(f.name)}">${escapeAttr(f.name)}</a>
                <span class="occf-size">${fmtOccBytes(f.bytes)}</span>
                <button type="button" class="occf-del" data-del="${f.id}" title="Delete attachment" aria-label="Delete attachment">✕</button>
            </div>`).join('')
        : `<div class="occf-empty"><span class="occf-empty-ic">📭</span><span>No attachments yet.</span></div>`;
    const yearlyHtml = occasionSupported
        ? `<div class="occf-group">
               <div class="occf-group-hd">
                   <span class="occf-group-title">Recurring attachments</span>
                   <span class="occf-count">${files.length}</span>
               </div>
               <div class="occf-hint">${escapeAttr(tag)}</div>
               ${files.length ? `<div class="occf-list">${list}</div>` : list}
               <label class="occf-drop occf-drop-occ" tabindex="0">
                   <input type="file" multiple accept="application/pdf,.pdf,.doc,application/msword,.docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document,.zip,application/zip" hidden>
                   <span class="occf-drop-ic">＋</span>
                   <span class="occf-drop-txt">Drop PDF, Word or ZIP files here, or click to choose</span>
               </label>
           </div>`
        : (serviceScores.length ? '' : `<div class="occf-group"><div class="occf-empty"><span class="occf-empty-ic">📭</span><span>${
               // Wedding/Funeral haben BEWUSST keine jaehrlich wiederkehrenden Anhaenge — dort
               // waere „kein Anlass ableitbar" irritierend, es fehlen nur die erzeugten Noten.
               (currentLayout?.name === 'wedding' || currentLayout?.name === 'funeral')
                   ? 'No generated sheet music yet — use \u201ePDF for Musicians\u201c or \u201eGenerate PDFs\u201c.'
                   : 'No liturgical occasion can be derived for this service — no recurring attachments.'
           }</span></div></div>`);

    // Reihenfolge: erzeugte Noten oben über die ganze Breite, darunter die wiederkehrenden Anhänge.
    el.innerHTML = generatedHtml + (yearlyHtml ? `<div class="occf-row">${yearlyHtml}</div>` : '');

    if (!occasionSupported) return;   // kein Upload/Delete-Wiring ohne Anlass
    const input = el.querySelector('.occf-drop-occ input[type=file]');
    const drop = el.querySelector('.occf-drop-occ');
    input.onchange = (ev) => { const fs = [...ev.target.files]; ev.target.value = ''; uploadOccasionFiles(el, fs); };
    drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('drag'); });
    drop.addEventListener('dragleave', () => drop.classList.remove('drag'));
    drop.addEventListener('drop', e => { e.preventDefault(); drop.classList.remove('drag'); uploadOccasionFiles(el, [...(e.dataTransfer.files || [])]); });
    el.querySelectorAll('[data-del]').forEach(b => b.onclick = () => deleteOccasionFile(el, +b.dataset.del));
}

/** POST mit Upload-Fortschritt (fetch kann keinen Upload-Progress melden). */
function occUploadWithProgress(url, formData, onProgress) {
    return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', url);
        xhr.withCredentials = true;
        // XHR läuft am fetch-interceptor vorbei → CSRF-Header manuell setzen
        const csrf = authService.getCsrfToken?.();
        if (csrf) xhr.setRequestHeader('X-CSRF-Token', csrf);
        xhr.upload.onprogress = e => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
        xhr.onload = () => {
            let d = {};
            try { d = JSON.parse(xhr.responseText); } catch { /* leer */ }
            if (xhr.status >= 200 && xhr.status < 300 && !d.error) resolve(d);
            else reject(new Error(d.error || `HTTP ${xhr.status}`));
        };
        xhr.onerror = () => reject(new Error('Network error'));
        xhr.send(formData);
    });
}

/** Wiederkehrende Anhänge hochladen — mehrere Dateien nacheinander (Drag & Drop oder Dateiauswahl), Liste danach einmal neu laden. */
async function uploadOccasionFiles(el, files) {
    const all = (files || []).filter(Boolean);
    if (!all.length) return;
    const bad = all.filter(f => !/\.(pdf|docx?|zip)$/i.test(f.name));
    if (bad.length) notify.error(`Only PDF, Word (DOC/DOCX) or ZIP files are allowed — skipped: ${bad.map(f => f.name).join(', ')}`);
    const queue = all.filter(f => !bad.includes(f));
    if (!queue.length) return;
    const serviceId = el.dataset.serviceId || currentService.id;
    // Fortschritt an die Anlass-Dropzone hängen.
    const drop = el.querySelector('.occf-drop-occ');
    drop.classList.add('uploading');
    const prog = document.createElement('div');
    prog.className = 'occf-prog';
    prog.innerHTML = `<div class="occf-prog-name"></div>
        <div class="occf-prog-track"><div class="occf-prog-bar"></div></div>
        <div class="occf-prog-pct">0%</div>`;
    drop.appendChild(prog);
    const name = prog.querySelector('.occf-prog-name');
    const bar = prog.querySelector('.occf-prog-bar');
    const pct = prog.querySelector('.occf-prog-pct');
    let ok = 0;
    const failed = [];
    for (let i = 0; i < queue.length; i++) {
        const file = queue[i];
        name.textContent = queue.length > 1 ? `${file.name} (${i + 1}/${queue.length})` : file.name;
        bar.style.setProperty('--p', '0%'); pct.textContent = '0%';
        const fd = new FormData();
        fd.append('action', 'upload');
        fd.append('dienste_id', serviceId);
        fd.append('file', file);
        try {
            await occUploadWithProgress('/api/occasion-files.php', fd, p => {
                const v = Math.round(p * 100);
                bar.style.setProperty('--p', v + '%');
                pct.textContent = v < 100 ? `${v}%` : 'Processing…';
            });
            ok++;
        } catch (e) {
            logger.warn('OccasionFile upload failed', e);
            failed.push(`${file.name}: ${e.message}`);
        }
    }
    if (ok) notify.success(ok === 1 ? 'Attachment saved — appears every year on this occasion.' : `${ok} attachments saved — they appear every year on this occasion.`);
    if (failed.length) notify.error('Upload failed: ' + failed.join(' · '));
    if (ok) {
        await loadOccasionFiles(el);   // re-rendert el → Progress-UI verschwindet mit
    } else {
        prog.remove();
        drop.classList.remove('uploading');
    }
}

async function deleteOccasionFile(el, id) {
    const ok = await confirm({ title: 'Delete attachment', message: 'This attachment will then disappear for ALL years of this occasion. Continue?', confirmText: 'Delete', danger: true });
    if (!ok) return;
    try {
        const res = await fetch('/api/occasion-files.php', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
            body: JSON.stringify({ action: 'delete', id })
        });
        const d = await res.json().catch(() => ({}));
        if (!res.ok || d.error) throw new Error(d.error || `HTTP ${res.status}`);
        await loadOccasionFiles(el);
    } catch (e) {
        logger.warn('OccasionFile delete failed', e);
        notify.error('Delete failed: ' + e.message);
    }
}

/** Speichert alle occasion-note-Felder des Layouts in OccasionNotes (anlass-gebunden). */
async function saveOccasionNotes(layout, prefix) {
    for (const section of layout.sections) {
        for (const field of (section.fields || [])) {
            if (field.type !== 'occasion-note') continue;
            const el = document.getElementById(`${prefix}Details${field.id}`);
            if (!el || el.dataset.supported !== 'true') continue;
            try {
                await fetch('/api/occasion-notes.php', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ dienste_id: currentService.id, notes: el.value || '' })
                });
            } catch (e) { logger.warn('OccasionNote save failed', e); }
        }
    }
}

// ============================================================
// EVENT HANDLERS
// ============================================================

/* Module-level on purpose: the dialog outlives its contents, and a closure created inside
   setupEventListeners would capture that open's elements (occBtn …) and keep the whole old
   dialog tree alive. */
function onMusicLabelDblClick(e) {
    const label = e.target.closest('.music-field-row[data-field-type="music-select"] .field-label');
    if (!label) return;
    e.preventDefault();
    window.getSelection?.()?.removeAllRanges?.();   // versehentliche Text-Markierung aufheben
    const sel = label.closest('.music-field-row')?.querySelector('select');
    openWorkDetailById(sel?.value || '');
}

function setupEventListeners(dlg, layout, opts = {}) {
    const prefix = layout.prefix || 'dynamic';

    // Close buttons
    dlg.querySelectorAll('[data-action="close"]').forEach(btn => {
        btn.onclick = () => modalManager.close(dlg);
    });

    // Save button
    const saveBtn = document.getElementById(`${prefix}DetailsSave`);
    if (saveBtn) {
        saveBtn.onclick = async () => {
            // Not saved (the conflict question cancelled, or an error): the dialog stays, with what was typed
            if (await saveServiceDetail(layout, false) === false) return;
            modalManager.close(dlg);
        };
    }

    // „Anhänge": Footer-Button zeigt nur die Büroklammer (+ Anzahl), öffnet ein eigenes Modal.
    const occBtn = document.getElementById(`${prefix}OccFilesBtn`);
    if (occBtn) {
        refreshOccBtnCount(occBtn);
        occBtn.onclick = () => openOccasionFilesModal(occBtn);
    }

    // „Nicht zuständig"-Toggle: Dienst bleibt sichtbar, wird aber als nicht-zuständig markiert.
    // WICHTIG: Der Dialog (#DIALOG_ID) wird für ALLE Layouts wiederverwendet — nur sein innerHTML
    // wird getauscht, die Klassen am <dialog> bleiben. Der Sperr-Zustand muss deshalb bei JEDEM
    // Öffnen neu gesetzt werden, auch in Layouts ohne „Not responsible"-Button (z.B. mass);
    // sonst bleibt .nr-active von einer nicht-zuständigen Wedding/Quinceañera hängen und sperrt
    // alle danach geöffneten Modals.
    const notRespBtn = document.getElementById(`${prefix}NotRespBtn`);
    const paintNotResp = () => {
        const on = !!getField(fullServiceRecord, 'NotResponsible');
        // Bei „nicht zuständig": Music-Selection + Download-/Email-Buttons sperren
        // (Banner „No Music provided" wird per CSS via .nr-active eingeblendet).
        dlg.classList.toggle('nr-active', on);
        dlg.querySelectorAll('.footer-actions-left button').forEach(b => {
            if (b.id === `${prefix}NotRespBtn` || b.id === `${prefix}OccFilesBtn`) return;
            b.disabled = on; b.classList.toggle('nr-locked', on);
        });
        if (notRespBtn) {
            notRespBtn.classList.toggle('active', on);
            notRespBtn.textContent = on ? '🔓 Responsible again' : '🔒 Not responsible';
        }
    };
    paintNotResp();
    if (notRespBtn) {
        notRespBtn.onclick = async () => {
            const next = getField(fullServiceRecord, 'NotResponsible') ? 0 : 1;
            notRespBtn.disabled = true;
            try {
                const res = await fetch(`/api/db-proxy.php?table=Dienste&id=${currentService.id}`, {
                    method: 'PUT', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
                    body: JSON.stringify({ fields: { NotResponsible: next } })
                });
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                fullServiceRecord.NotResponsible = next;
                dataService.updateLocalRecord('Dienste', currentService.id, { NotResponsible: next });
                paintNotResp();
                notify.success(next ? 'Marked as "not responsible".' : 'Marking removed.');
                if (typeof window.rerenderServices === 'function') window.rerenderServices();
            } catch (e) { notify.error('Could not save: ' + e.message); }
            finally { notRespBtn.disabled = false; }
        };
    }

    // ✨ Tunes via globalen AI-Toggle (unten rechts): Solange dieses Service-Modal offen ist,
    // zeigt ein Klick auf den AI-Assistenten direkt die passenden Hymn-Tunes (statt Chat).
    // Kein eigener Button nötig. Nur für Admins/Music-Director.
    if (authService.isAdmin()) {
        const aiToggle = document.getElementById('ai-toggle');
        if (aiToggle) {
            const onAiToggleClick = (ev) => {
                if (!dlg.classList.contains('modal-active')) return; // Modal schon zu → normaler Chat
                ev.preventDefault();
                ev.stopImmediatePropagation();   // verhindert das normale Sidebar-Öffnen
                showServiceTunesPanel(dlg);
            };
            aiToggle.addEventListener('click', onAiToggleClick, true); // capture-Phase: vor ai-sidebar
            dlg.addEventListener('modal-closed', () => {
                aiToggle.removeEventListener('click', onAiToggleClick, true);
                document.querySelector('.ai-tunes-panel')?.remove();   // liegt auf <body>
            }, { once: true });
        }
    }

    // OLQA-Wochenende: Messe-Leiste links (nach den Behaviors, damit sie das Offertory-Feld steuert)
    initWeekendNav(dlg, prefix, opts.weekend || null, layout);
    // Prelude-Konzert + Messe: anderes Fenster öffnen (der Dialog wird wiederverwendet)
    dlg.classList.toggle('lk-fixed', !!opts.linked && !opts.weekend);   // feste Größe, nur der Inhalt wechselt
    dlg.querySelectorAll('[data-lk-svc]').forEach(b => {
        b.onclick = () => { if (!b.classList.contains('active')) opts.linked?.open?.(b.dataset.lkSvc); };
    });

    // Abgesagte Probe (NoRehearsal): Music-Selection ausblenden — bei einer abgesagten Probe
    // gibt es nichts zu proben. Reagiert live auf die „Cancelled"-Checkbox und beim Öffnen.
    // (Die Werte bleiben im DOM erhalten → Aufheben der Absage zeigt sie wieder.)
    const noRehCb = document.getElementById(`${prefix}DetailsNoRehearsal`);
    if (noRehCb) {
        const paintCancelled = () => dlg.classList.toggle('cancelled-active', noRehCb.checked);
        paintCancelled();
        noRehCb.addEventListener('change', paintCancelled);
    }

    // Download & Email buttons are handled by behaviors (download-all, cantor-email)

    // Listen for worksData/filesData-updated (fired by archive after create/edit/upload)
    const onDataUpdated = () => refreshWorksAndWarnings(layout);
    window.addEventListener('worksData-updated', onDataUpdated);
    window.addEventListener('filesData-updated', onDataUpdated);
    // Clean up listeners when modal closes
    const origClose = dlg.querySelectorAll('[data-action="close"]');
    const cleanupListeners = () => {
        window.removeEventListener('worksData-updated', onDataUpdated);
        window.removeEventListener('filesData-updated', onDataUpdated);
    };
    dlg.addEventListener('modal-closed', cleanupListeners, { once: true });

    // Preview buttons
    dlg.querySelectorAll('.preview-btn[data-field]').forEach(btn => {
        btn.onclick = () => handlePreviewClick(btn.dataset.field, prefix);
    });

    // Doppelklick auf den Feld-Titel eines Musik-Slots → Detail-Modal des AUSGEWÄHLTEN Werks öffnen.
    // NUR EINMAL pro dlg verdrahten (dlg wird wiederverwendet) — sonst akkumuliert der Listener
    // und ein Doppelklick öffnet mehrere Modale (→ mehrfaches ESC nötig).
    if (!dlg.dataset.titleDblWired) {
        dlg.dataset.titleDblWired = '1';
        dlg.addEventListener('dblclick', onMusicLabelDblClick);
    }

    // Auto-save on change (non-view-only)
    if (!isViewOnly) {
        for (const section of layout.sections) {
            for (const field of (section.fields || [])) {
                if (field.type === 'readonly') continue;

                // time-pair: auto-save on blur for both Von and Bis inputs
                if (field.type === 'time-pair') {
                    const vonEl = document.getElementById(`${prefix}DetailsVon${field.pairIndex}`);
                    const bisEl = document.getElementById(`${prefix}DetailsBis${field.pairIndex}`);
                    if (vonEl) vonEl.onblur = () => saveServiceDetail(layout, true);
                    if (bisEl) bisEl.onblur = () => saveServiceDetail(layout, true);
                    continue;
                }

                const elId = `${prefix}Details${field.id}`;
                const el = document.getElementById(elId);
                if (!el) continue;

                if (field.type === 'textarea') {
                    el.onblur = () => saveServiceDetail(layout, true);
                } else {
                    el.onchange = () => {
                        saveServiceDetail(layout, true);
                        applyFieldWarnings(layout);
                    };
                }
            }
        }

        // Auto-save for readings sidebar editable fields
        const readingNumber = document.getElementById(`${prefix}DetailsReadingNumber`);
        if (readingNumber) readingNumber.onblur = () => saveServiceDetail(layout, true);

        // The readings of the service: saved like any other field, marked when they differ from the calendar
        for (const { elId } of READING_FIELDS) {
            const el = document.getElementById(`${prefix}Details${elId}`);
            if (!el) continue;
            el.onchange = async () => {
                markChangedReadings(prefix);
                await saveServiceDetail(layout, true);
                markChangedReadings(prefix);   // whose Gospel verse it is follows what is stored
            };
        }

        const gospelVerse = document.getElementById(`${prefix}DetailsGospelVerse`);
        if (gospelVerse) {
            gospelVerse.onchange = async () => {
                if (gospelVerseBelongsToDay(prefix)) {
                    const calendar = _calendar;
                    if (!(await saveCalendarGospelVerse(gospelVerse.value.trim()))) {
                        // Not stored: the field shows the verse the day still has
                        if (calendar === _calendar) gospelVerse.value = calendar.verse;
                        markChangedReadings(prefix);
                        return;
                    }
                }
                await saveServiceDetail(layout, true);
                // A service without a verse of its own shows the one of the day
                if (!gospelVerse.value.trim() && _calendar?.verse) gospelVerse.value = _calendar.verse;
                markChangedReadings(prefix);
            };
        }

        const resetBtn = document.getElementById(`${prefix}ReadingsReset`);
        if (resetBtn) {
            resetBtn.onclick = async () => {
                if (!_calendar) return;
                for (const { elId, dbKey } of READING_FIELDS) {
                    const el = document.getElementById(`${prefix}Details${elId}`);
                    if (el && _calendar.readings) el.value = _calendar.readings[dbKey];
                }
                if (gospelVerse) gospelVerse.value = _calendar.verse;
                markChangedReadings(prefix);
                await saveServiceDetail(layout, true);
                markChangedReadings(prefix);
                refreshOverviewForReadings(layout);
            };
        }

        /* The AI overview is written for the readings: once the readings are left (and when the
           dialog closes) it is written again if they changed. */
        const grid = dlg.querySelector('.readings-grid');
        if (grid) {
            grid.addEventListener('focusout', (e) => {
                if (!grid.contains(e.relatedTarget)) refreshOverviewForReadings(layout);
            });
        }
        dlg.addEventListener('modal-closed', () => refreshOverviewForReadings(layout), { once: true });
    }
}

async function handlePreviewClick(fieldId, prefix) {
    const el = document.getElementById(`${prefix}Details${fieldId}`);
    if (!el?.value) return notify.info('Please select a work first');

    // Reine PDF-Vorschau (wie bei „matching hymn tunes") statt Annotator.
    const title = el.options[el.selectedIndex]?.textContent || fieldId;
    const { PdfPreviewSimple } = await import('/src/components/PdfPreviewSimple.js');
    new PdfPreviewSimple().showForWork(el.value, title);
}

// ============================================================
// VIEW-ONLY MODE
// ============================================================

function applyViewOnlyMode(dlg, prefix) {
    // Nur ansehen: ✕ der Auswahlfelder (SearchableSelect) ausblenden — Regel in SearchableSelect.js
    dlg.classList.add('is-view-only');
    // „+ Choir Anthem after Communion" ist eine Bearbeiten-Aktion → beim Ansehen weg (Chorvorschläge: choir-suggestions.js)
    if (!document.getElementById('view-only-hide-css')) {
        const st = document.createElement('style');
        st.id = 'view-only-hide-css';
        st.textContent = '.is-view-only .pca-add { display: none !important; }';
        document.head.appendChild(st);
    }
    dlg.querySelectorAll('input, select, textarea').forEach(el => {
        el.disabled = true;
        el.style.opacity = '1';
    });

    const saveBtn = dlg.querySelector(`#${prefix}DetailsSave`);
    if (saveBtn) saveBtn.style.display = 'none';

    const emailBtn = dlg.querySelector(`#btn${capitalize(prefix)}Email`);
    if (emailBtn) emailBtn.style.display = 'none';

    const footerRight = dlg.querySelector('.footer-actions-right');
    const cancelBtn = footerRight?.querySelector('[data-action="close"]');
    if (cancelBtn) cancelBtn.textContent = 'Close';

    const header = dlg.querySelector('.modal-hd');
    if (header && !header.querySelector('.view-only-badge')) {
        const badge = document.createElement('span');
        badge.className = 'view-only-badge';
        badge.textContent = 'View Only';
        badge.style.cssText = 'background: var(--brand-gold); color: white; padding: 2px 8px; border-radius: 4px; font-size: 11px; margin-left: 10px;';
        header.querySelector('.header-info')?.appendChild(badge);
    }
}

function resetViewOnlyMode(dlg, prefix) {
    dlg.classList.remove('is-view-only');
    dlg.querySelectorAll('input, select, textarea').forEach(el => {
        el.disabled = false;
        el.style.opacity = '';
    });

    const saveBtn = dlg.querySelector(`#${prefix}DetailsSave`);
    if (saveBtn) saveBtn.style.display = '';

    const emailBtn = dlg.querySelector(`#btn${capitalize(prefix)}Email`);
    if (emailBtn) emailBtn.style.display = '';

    const footerRight = dlg.querySelector('.footer-actions-right');
    const cancelBtn = footerRight?.querySelector('[data-action="close"]');
    if (cancelBtn) cancelBtn.textContent = 'Cancel';

    const badge = dlg.querySelector('.view-only-badge');
    if (badge) badge.remove();
}

// ============================================================
// LAYOUT LOADING
// ============================================================

const layoutCache = {};

/**
 * Load a layout by name from the server
 * @param {string} name - Layout name (e.g., 'wedding')
 * @returns {Object|null} Layout JSON or null if not found
 */
export async function loadLayout(name) {
    // Erst ohne Cache laden um die Version zu kennen, dann mit Version als Cache-Key.
    // So werden Layout-Änderungen (neue version-Nummer) automatisch in laufenden Sessions erkannt.
    try {
        const res = await fetch(`/api/modal-layouts.php?name=${encodeURIComponent(name)}`);
        if (!res.ok) return null;
        const layout = await res.json();
        const cacheKey = `${name}@${layout.version ?? 1}`;
        // Vorherige (veraltete) Version aus Cache entfernen
        for (const k of Object.keys(layoutCache)) {
            if (k.startsWith(name + '@') && k !== cacheKey) delete layoutCache[k];
        }
        layoutCache[cacheKey] = layout;
        return layout;
    } catch (e) {
        logger.debug(`ModalLayoutRenderer: Layout '${name}' not found, using fallback`);
        return null;
    }
}

/**
 * Invalidate layout cache entry
 */
export function invalidateLayoutCache(name) {
    if (name) {
        // Alle Einträge mit diesem Namen-Präfix löschen (inkl. versionierte Keys)
        for (const k of Object.keys(layoutCache)) {
            if (k === name || k.startsWith(name + '@')) delete layoutCache[k];
        }
    }
    else Object.keys(layoutCache).forEach(k => delete layoutCache[k]);
}

// ============================================================
// PUBLIC API
// ============================================================

/**
 * Show a service modal using a JSON layout
 * @param {Object} layout - Layout JSON definition
 * @param {Object} service - Service data (id, typCode, etc.)
 * @param {boolean} viewOnly - Read-only mode
 */
// Installiert die generischen Drop-Zonen (Musik-Slots) EINMAL pro Dialog. Akzeptiert jeden
// Drag mit `text/x-church-work` ({worksId,label}) — egal ob Quelle der KI-Assistent oder
// die Chorvorschlag-Karten sind. Idempotent via Flag, da der Dialog wiederverwendet wird.
function installWorkSlotDropTargets(dlg) {
    if (!dlg || dlg._workDropInstalled) return;
    dlg._workDropInstalled = true;

    const SLOT_SEL = '.music-field-row[data-field-type="music-select"]';
    const clearHighlight = () => {
        document.body.classList.remove('ai-tunes-dragging');
        dlg.querySelectorAll('.ai-slot-drop-active').forEach(el => el.classList.remove('ai-slot-drop-active'));
    };
    dlg.addEventListener('dragover', (e) => {
        const row = e.target.closest?.(SLOT_SEL);
        if (!row || ![...(e.dataTransfer?.types || [])].includes('text/x-church-work')) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
        row.classList.add('ai-slot-drop-active');
    });
    dlg.addEventListener('dragleave', (e) => { e.target.closest?.(SLOT_SEL)?.classList.remove('ai-slot-drop-active'); });
    dlg.addEventListener('drop', (e) => {
        const row = e.target.closest?.(SLOT_SEL);
        if (!row) return;
        const raw = e.dataTransfer.getData('text/x-church-work');
        if (!raw) return;
        e.preventDefault();
        clearHighlight();   // Drop entfernt den Drag-Quell-Knoten ggf. → dragend bleibt aus → hier sicher aufräumen
        let data; try { data = JSON.parse(raw); } catch { return; }
        const sel = row.querySelector('select');
        const fieldId = row.dataset.field;
        if (!sel || !data.worksId) return;
        // Option ggf. ergänzen, damit der Wert sicher greift (auch bei gefilterter Optionsliste).
        if (![...sel.options].some(o => o.value === String(data.worksId))) {
            sel.add(new Option(data.label || `Work ${data.worksId}`, String(data.worksId)));
        }
        sel.value = String(data.worksId);
        searchableInstances[fieldId]?.refresh?.();
        sel.dispatchEvent(new Event('change', { bubbles: true }));   // → Auto-Save + Warnungen
        notify.success(`"${data.label}" → ${row.querySelector('.field-label')?.textContent?.trim() || 'Field'}`);
        // Probenplaner (Rückwärts-Eintragung) läuft zentral beim Auto-Save via collectAutofillCandidates,
        // gilt also für Drag&Drop UND Dropdown gleichermaßen — hier kein eigener Trigger nötig.
    });
}

// Kleines „Wie viele Proben?"-Popup. Resolved mit der Zahl oder null (Abbruch).
function _promptRehearsalCount({ available, label }) {
    return new Promise((resolve) => {
        const max = available ? Math.max(1, available) : 20;
        const def = Math.min(2, max);
        const availLine = available
            ? `<div class="arp-avail">${available} upcoming rehearsal${available === 1 ? '' : 's'} before this service</div>`
            : '';
        const wrap = document.createElement('div');
        wrap.className = 'mm-modal anthem-reh-prompt';
        wrap.innerHTML = `
            <div class="arp-title">Rehearse this piece</div>
            <div class="arp-sub">"${esc(label)}" is a choir piece of this service. In how many rehearsals before the service should it be practiced? (Saved on the piece for next time.)</div>
            <div class="arp-row">
                <button type="button" class="arp-step" data-d="-1">−</button>
                <input type="number" class="arp-input" min="1" max="${max}" value="${def}">
                <button type="button" class="arp-step" data-d="1">+</button>
            </div>
            ${availLine}
            <div class="arp-actions">
                <button type="button" class="arp-cancel">Cancel</button>
                <button type="button" class="arp-ok">Schedule</button>
            </div>`;
        document.body.appendChild(wrap);

        const input = wrap.querySelector('.arp-input');
        const clamp = () => { let v = parseInt(input.value, 10) || 1; input.value = Math.max(1, Math.min(max, v)); };
        let settled = false;
        const done = (val) => { if (settled) return; settled = true; modalManager.close(wrap); wrap.remove(); resolve(val); };

        wrap.querySelectorAll('.arp-step').forEach(b =>
            b.addEventListener('click', () => { input.value = (parseInt(input.value, 10) || 1) + Number(b.dataset.d); clamp(); }));
        input.addEventListener('input', clamp);
        input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); clamp(); done(parseInt(input.value, 10)); } });
        wrap.querySelector('.arp-cancel').addEventListener('click', () => done(null));
        wrap.querySelector('.arp-ok').addEventListener('click', () => { clamp(); done(parseInt(input.value, 10)); });

        modalManager.open(wrap, { closeOnBackdrop: true, closeOnEsc: true, onClose: () => done(null) });
        requestAnimationFrame(() => input.focus());
    });
}

// Prüft, ob der (ggf. extra breite) Dialog komplett ins Browserfenster passt.
// Das breite Chorvorschlag-Modal (1650px) wird normal nur über die Content-Fläche
// neben der Sidebar zentriert und ragt auf kleineren Screens rechts heraus. In dem
// Fall ignorieren wir den Sidebar-Versatz und zentrieren über das GANZE Fenster.
function fitModalToWindow(dlg) {
    if (!dlg || !dlg.classList.contains('modal-active')) return;
    dlg.classList.remove('fit-window');                 // erst zurücksetzen, dann frisch messen
    const r = dlg.getBoundingClientRect();
    const overflows = r.left < 0 || r.right > window.innerWidth + 0.5;
    if (overflows) dlg.classList.add('fit-window');
}

export async function showFromLayout(layout, service, viewOnly = false, opts = {}) {
    isViewOnly = viewOnly;
    currentService = service;
    currentWeekendMasses = opts.weekend?.masses || null;
    currentLayout = layout;
    const mySeq = ++_dialogSeq;
    // Schnell hintereinander geöffnet: ein älterer, noch ladender Aufruf darf das Fenster des neueren
    // nicht mehr anfassen (sonst bleibt es leer bzw. hängt) — nach jedem await prüfen.
    const superseded = () => mySeq !== _dialogSeq;

    ensureStylesLoaded();

    try {
        const [works, composers, tunes, categories, files, fileTypes, hymnals] = await Promise.all([
            dataService.load('Works'),
            dataService.load('Composer'),
            dataService.load('Tunes'),
            dataService.load('Category'),
            dataService.load('Files'),
            dataService.load('FileTypes'),
            dataService.load('Hymnals')
        ]);
        if (superseded()) return;

        worksData = works || [];
        composerData = composers || [];
        tunesData = tunes || [];
        categoryData = categories || [];
        filesData = files || [];
        fileTypesData = fileTypes || [];
        liturgicalUseData = [];   // LiturgicalUse + LiturgicalYear abgeschafft → immer leer
        hymnalsData = hymnals || [];
        liturgicalYearData = [];  // Wedding/Funeral jetzt via Occasions + Works.Tags

        _ensureLookupIndexes();

        // Create/reuse dialog
        destroySearchableInstances();
        let dlg = document.getElementById(DIALOG_ID);
        if (dlg) {
            // Umschalten über die Leiste: neuen Inhalt verdeckt aufbauen, erst befüllt zeigen
            dlg.classList.toggle('lk-loading', !!opts.linked && dlg.classList.contains('modal-active'));
            dlg.innerHTML = generateDialogHtml(layout, opts);
        } else {
            dlg = document.createElement('dialog');
            dlg.id = DIALOG_ID;
            dlg.className = 'service-modal-dialog dynamic-layout-dialog';
            dlg.innerHTML = generateDialogHtml(layout, opts);
            document.body.appendChild(dlg);
            dlg.addEventListener('modal-closed', () => {
                _stopPresence?.();
                _stopPresence = null;
                scheduleDialogRelease(dlg);
                router.setParam('service', null);
            });
        }
        _stopPresence?.();   // the dialog element is reused: a service still shown is replaced now
        _stopPresence = null;
        _dialogReleased = false;
        _formBase = null;
        _storedValues = null;
        _givenUp = {};
        _defaultedKeys = new Set();
        _calendar = null;

        // Start from the stored service, not from what the cache happens to have
        const stored = await refreshRecord(dataService, 'Dienste', service.id);
        if (superseded()) return;
        if (stored === 'gone') {
            notify.warning('This service has been deleted.');
            if (typeof window.rerenderServices === 'function') window.rerenderServices();
            return;
        }
        const dienste = dataService.get('Dienste') || [];
        const record = dienste.find(d => String(d.id ?? d.fields?.DiensteID ?? d.DiensteID) === String(service.id));
        if (!record) throw new Error('Record not found');
        fullServiceRecord = record.fields ? { ...record.fields, id: record.id } : { ...record };
        _storedValues = { ...fullServiceRecord };
        _overview = { readings: readingsSignature(fullServiceRecord) };

        const prefix = layout.prefix || 'dynamic';

        const datumEl = document.getElementById(`${prefix}DetailsDatum`);
        if (datumEl) datumEl.textContent = formatDateDisplay(getField(fullServiceRecord, 'Datum'));
        const timeEl = document.getElementById(`${prefix}DetailsTime`);
        if (timeEl) timeEl.textContent = formatTime(getField(fullServiceRecord, 'Uhrzeit'));
        // Abweichender Ort (Dienste.Location, z. B. „Parish Athletic Center") in der Kopfzeile (13.11.2026)
        const locEl = document.getElementById(`${prefix}DetailsLocation`);
        const loc = String(getField(fullServiceRecord, 'Location') || '').trim();
        if (locEl) { locEl.textContent = loc ? `📍 ${loc}` : ''; locEl.hidden = !loc; }

        // Schola-Flag: singt die Schola (Chor 17) in dieser Messe? → gregorianische Proprien in den Slots.
        _serviceHasSchola = fullServiceRecord ? getChoirIdsForService(fullServiceRecord.id).includes(CHOIR_SCHOLA) : false;

        // Anlass-verknüpfte Werke (Psalm/Gospel Acclamation) vor dem Befüllen der Selects laden.
        if (_hasLiturgicalSundayField(layout) || layout?.name === 'wedding' || layout?.name === 'funeral') await loadOccasionWorkIds();
        if (superseded()) return;

        populateMusicSelects(layout);
        populateGenericFields(layout);
        populateReadingsSidebar(prefix);
        applyFieldWarnings(layout);
        /* The form as the record fills it, read before anything else touches it. What a behavior
           fills in afterwards (e.g. the reading number from the central table) differs from
           this and is therefore saved, like a change made by hand. The same goes for a piece the
           layout suggests for an empty slot: the form shows it, the service does not have it
           yet, so the first save stores it. */
        _formBase = viewOnly ? null : unsetDefaults(collectServiceFields(layout), _defaultedKeys);
        setupEventListeners(dlg, layout, opts);

        // Drop-Zonen für Werk-Drag&Drop (KI-Assistent + Chorvorschläge) einmal pro Dialog installieren.
        installWorkSlotDropTargets(dlg);

        // View-only mode
        if (viewOnly) applyViewOnlyMode(dlg, prefix);
        else resetViewOnlyMode(dlg, prefix);

        // Legacy migration: convert old options to behavior entries
        migrateLayoutBehaviors(layout);

        // Every service dialog: the "Last changed" line (behaviors/last-changed.js). Added here, not in the
        // layout files, so saved layouts need no edit.
        layout.behaviors = layout.behaviors || [];
        for (const auto of ['last-changed', 'work-scoring', 'label-row-align']) {   // label-row-align: Feldköpfe einer Zeile gleich hoch (15.12.2026); work-scoring: „🎼“ Besetzung je Stück (13.12.2026)
            if (!layout.behaviors.some(b => (typeof b === 'string' ? b : b.name) === auto)) layout.behaviors.push({ name: auto });
        }

        // Initialize behavior plugins
        if (layout.behaviors?.length) {
            await initBehaviors(layout.behaviors, {
                dlg,
                prefix,
                service,
                record: fullServiceRecord,
                layout,
                worksData,
                composerData,
                categoryData,
                searchableInstances,
                isViewOnly: viewOnly,
                saveFn: (silent) => saveServiceDetail(layout, silent),
                getField,
                getCategoryId,
                // The readings sidebar: what the calendar has for the day, and whether the service differs
                showCalendarReadings: (entry, cycle) => { if (!superseded()) showCalendarReadings(prefix, entry, cycle); },
                hasOwnReadings: () => changedReadings(prefix).length > 0,
                refreshReadingsOverview: () => refreshOverviewForReadings(layout, true),
            });
        }
        if (superseded()) return;
        // The session ended while this was loading: nothing opens on top of the sign-in form
        if (!authService.isLoggedIn()) return;

        modalManager.open(dlg, { closeOnBackdrop: false });
        dlg.classList.remove('lk-loading');
        router.setParam('service', service.id);   // link to this service: …?service=<id>

        // Tell others who have this service open, and show who else has (a hint, nothing is locked)
        _stopPresence?.();
        _stopPresence = viewOnly ? null : showWhoElseIsHere('Dienste', service.id, dlg.querySelector('.modal-bd') || dlg);

        // Breites Modal (Chorvorschläge) ggf. über das ganze Fenster zentrieren statt rechts abzuschneiden.
        requestAnimationFrame(() => fitModalToWindow(dlg));
        if (dlg._fitResizeHandler) window.removeEventListener('resize', dlg._fitResizeHandler);
        const onResize = () => {
            if (!document.body.contains(dlg) || !dlg.classList.contains('modal-active')) {
                window.removeEventListener('resize', onResize);
                return;
            }
            fitModalToWindow(dlg);
        };
        dlg._fitResizeHandler = onResize;
        window.addEventListener('resize', onResize);

    } catch (e) {
        document.getElementById(DIALOG_ID)?.classList.remove('lk-loading');
        logger.error('ModalLayoutRenderer Error', e);
        notify.error('Could not open service details');
    }
}

/**
 * Get the layout name for a service type code.
 * Maps typCode → layout name (used by Services.js).
 */
export function getLayoutNameForType(typCode) {
    const serviceTypes = dataService.get('ServiceTypes') || [];
    const st = serviceTypes.find(s =>
        String(s.ServiceTypesID || s.id) === String(typCode)
    );
    if (st?.Modal) return st.Modal;

    // Fallback until ServiceTypes cache is populated
    const FALLBACK = { 1: 'mass', 5: 'choir', 6: 'choir', 7: 'funeral', 8: 'wedding', 9: 'concert', 10: 'schoolservice' };
    return FALLBACK[typCode] || null;
}

// ============================================================
// ARCHIVE MODE: Field Rendering, CSS, HTML, Save Logic
// ============================================================

const API_BASE = '/api/db-proxy.php';

/**
 * Generate HTML for archive-mode fields, grouped by row.
 * Uses the shared generateFieldHtml() for each field.
 */
function generateArchiveRowsHtml(fields, prefix, opts) {
    const rows = new Map();
    for (const f of fields) {
        const r = f.row ?? 0;
        if (!rows.has(r)) rows.set(r, []);
        rows.get(r).push(f);
    }

    let html = '';
    const sortedRows = [...rows.entries()].sort((a, b) => a[0] - b[0]);

    for (const [, rowFields] of sortedRows) {
        const cols = rowFields[0].rowColumns || 1;
        if (cols === 1) {
            html += rowFields.map(f => generateFieldHtml(f, prefix, opts)).join('');
        } else {
            html += `<div class="${prefix}-row-${cols}">`;
            rowFields.sort((a, b) => (a.columnInRow || 0) - (b.columnInRow || 0));
            html += rowFields.map(f => generateFieldHtml(f, prefix, opts)).join('');
            html += '</div>';
        }
    }
    return html;
}

/**
 * Inject archive-specific CSS (dynamic per layout).
 */
// injectArchiveCSS → ausgelagert nach ModalArchiveCss.js (siehe Import oben)

/**
 * Derive the CSS prefix from a layout name, matching the Factory convention.
 * e.g. "archive-hymn" → "hdm", "archive-organ" → "odm"
 */
function archivePrefix(layout) {
    const shortName = layout.name.replace('archive-', '');
    return shortName.charAt(0) + 'dm';
}

// ============================================================
// PUBLIC: showArchiveDetail()
// ============================================================

/**
 * Show an archive detail modal using a JSON layout.
 * @param {Object} layout - Archive layout JSON
 * @param {number|string} workId - Works record ID
 * @param {Object} opts - { data, editMode }
 */
/** Einmalige Styles für die „Orgelwerke auf dieser Tune"-Tabelle. */
function ensureAtuneStyle() {
    if (document.getElementById('atune-organ-style')) return;
    const s = document.createElement('style');
    s.id = 'atune-organ-style';
    s.textContent = `
        .atune-organ-works { margin-top: 6px; }
        .atune-organ-works > label { display:block; font-weight:600; margin-bottom:6px; }
        .atune-organ-table { width:100%; border-collapse:collapse; font-size:.88rem; }
        .atune-organ-table td { padding:5px 8px; border-bottom:1px solid #eee; vertical-align:top; }
        .atune-organ-table td:nth-child(2) { color:#666; }
        .atune-organ-table td:last-child { width:28px; text-align:right; }
        .atune-organ-file { text-decoration:none; }
        .atune-wrap { position:relative; }
        .atune-search { width:100%; padding:10px 12px; border:1px solid #ddd; border-radius:6px; font-size:14px; box-sizing:border-box; }
        .atune-dropdown { display:none; position:absolute; top:100%; left:0; right:0; z-index:50; max-height:280px; overflow-y:auto; background:#fff; border:1px solid #ddd; border-radius:0 0 6px 6px; box-shadow:0 8px 20px rgba(0,0,0,.12); }
        .atune-dropdown.open { display:block; }
        .atune-option { padding:9px 12px; cursor:pointer; font-size:14px; border-bottom:1px solid #f0f0f0; display:flex; justify-content:space-between; gap:8px; }
        .atune-option:hover, .atune-option.highlighted { background:#7c3aed15; }
        .atune-empty { color:#999; cursor:default; }
        .atune-tag { font-size:11px; color:#999; flex:0 0 auto; }
        .atune-current { margin-top:6px; font-size:.85rem; color:#555; }
        .atune-organ-acc summary { cursor:pointer; font-size:11px; font-weight:600; color:#666; text-transform:uppercase; letter-spacing:.5px; padding:8px 0; user-select:none; }
        .atune-organ-acc summary:hover { color:#333; }
        .atune-organ-acc[open] summary { margin-bottom:4px; }
    `;
    document.head.appendChild(s);
}

export async function showArchiveDetail(layout, workId, opts = {}) {
    const name = layout.name;
    const p = archivePrefix(layout);

    // 1. Load or use provided reference data
    let data = opts.data || {};
    if (!data.works) {
        const tables = ['Works', 'Category', 'Language', 'Composer', 'Hymnals', 'Tunes', 'Files', 'ExternalLinks', 'FileTypes'];
        await Promise.all(tables.map(async t => {
            try { data[t.toLowerCase()] = await dataService.load(t, false) || []; }
            catch { data[t.toLowerCase()] = []; }
        }));
    }
    // Ensure FileTypes data is present (id reicht als PK; TypeID-Alias existiert nach der
    // Ninox→MariaDB-Migration nicht mehr). Reload nur, wenn komplett leer.
    const hasFileTypes = (data.filetypes?.length ?? 0) > 0
        && (data.filetypes[0]?.id !== undefined || data.filetypes[0]?.TypeID !== undefined);
    if (!hasFileTypes) {
        try { data.filetypes = await dataService.load('FileTypes', false) || []; }
        catch { data.filetypes = []; }
    }

    // Update module-level refs (for behaviors)
    worksData = data.works || [];
    composerData = data.composer || [];
    tunesData = data.tunes || [];
    categoryData = data.category || [];
    filesData = data.files || [];
    fileTypesData = data.filetypes || [];
    hymnalsData = data.hymnals || [];
    languageData = data.language || [];
    liturgicalUseData = [];   // abgeschafft
    liturgicalYearData = [];  // abgeschafft (Wedding/Funeral → Occasions + Works.Tags)
    externalLinksData = data.externallinks || [];
    // Refresh from cache if available
    const storedLinks = dataService.get('ExternalLinks');
    if (storedLinks && storedLinks.length > 0) externalLinksData = storedLinks;

    // Lookup-Maps neu aufbauen, sonst können Änderungen an FileTypes/Files
    // (z.B. neuer "Recording"-Type) nicht erkannt werden.
    _resetLookupIndexes();

    // 2. Find record. Start from the stored work, not from what the cache (or the caller's
    // list) happens to have.
    const isThisWork = w => String(w.WorksID) === String(workId) || String(w.Id) === String(workId);
    const refreshed = await refreshRecord(dataService, 'Works', workId);
    if (refreshed === 'gone') {
        notify.warning('This entry has been deleted.');
        window.dispatchEvent(new CustomEvent('worksData-updated', { detail: { WorksID: workId } }));
        return;
    }
    const rec = (refreshed === 'ok' && (dataService.get('Works') || []).find(isThisWork)) || worksData.find(isThisWork);
    if (!rec) { notify.error('Work not found'); return; }
    const wId = rec.WorksID || rec.Id || workId;
    /* What the server has for the work right now: the base a save is checked against
       (src/core/save-conflict.js). A copy, because `rec` is the cached record and takes the
       values as the form reads them after every save. */
    const storedValues = { ...rec };

    // 3. Inject CSS
    injectArchiveCSS(layout);
    ensureAtuneStyle();

    // 4. Prepare render context + generate HTML via shared pipeline
    const links = externalLinksData.filter(l => String(l.WorksID) === String(wId) && l.Url);
    const fileCount = filesData.filter(f => String(f.WorksID) === String(wId)).length;

    const renderOpts = {
        archiveRecord: rec,
        archiveData: data,
        archivePrefix: p,
        archiveLinks: links,
        archiveLiturgicalUse: liturgicalUseData,
        archiveFileCount: fileCount,
    };

    const dialogHtml = generateDialogHtml(layout, renderOpts);

    // The session ended while this was loading: nothing opens on top of the sign-in form
    if (!authService.isLoggedIn()) return;

    // 5. Create modal
    // Sieht aus jedem Kontext aus wie im Archiv: gleiche Groesse und Lage (anchorToPrevious:false,
    // nicht in den Rahmen des Dienst-Modals gezwaengt), und ein darunterliegendes Modal wird
    // abgedunkelt — der modal-manager legt dafuer EINE Abdunklung direkt unter dieses Modal.
    const modal = document.createElement('div');
    modal.className = `modal ${name}-detail-modal`;
    modal.innerHTML = `<div class="${name}-detail-box">${dialogHtml}</div>`;
    if (modal.querySelector(`.${p}-preview-col`)) modal.firstElementChild.classList.add('has-preview');

    document.body.appendChild(modal);
    // OLQA: Lizenz-Baustein einhängen — schreibt in die versteckten data-db-key-Felder
    const licMount = modal.querySelector('[data-lic-builder]');
    if (licMount) {
        import('/src/core/license-builder.js').then(({ mountLicenseBuilder }) => {
            const comp = (composerData || []).find(c => String(c.ComposerID ?? c.id ?? c.fields?.ComposerID) === String(getField(rec, 'ComposerID')));
            const cf = comp?.fields || comp || {};
            const builder = mountLicenseBuilder({
                mount: licMount, source: String(getField(rec, 'LicenseSource') || ''), credit: String(getField(rec, 'CopyrightText') || ''),
                publisher: String(getField(rec, 'Publisher') || ''), title: String(getField(rec, 'Title') || ''),
                composerName: [cf.FirstName, cf.LastName].filter(Boolean).join(' '),
                showPublisher: layout.licensePublisher !== false,   // das Archiv-Fenster hat kein eigenes Publisher-Feld; Chor: aus
                hideLineFor: layout.licenseHideLineFor || undefined,   // Chor: auch bei Public domain keine Zeile
                onChange: (f) => {
                    const src = modal.querySelector('#dm-license-source'), cr = modal.querySelector('#dm-copyright'), pub = modal.querySelector('#dm-publisher');
                    if (src) src.value = f.LicenseSource || '';
                    if (cr) cr.value = f.CopyrightText || '';
                    if (pub) pub.value = f.Publisher || '';
                },
            });
            // „Read © from PDF": KI schreibt die ©-Angabe vom Notenblatt ab (api/license-credits.php),
            // der Baustein bringt sie in die vorgeschriebene Form — wie beim Upload.
            const readBtn = modal.querySelector('[data-lic-read]');
            if (readBtn) readBtn.addEventListener('click', async () => {
                readBtn.disabled = true;
                const orig = readBtn.textContent;
                readBtn.textContent = '⏳ Reading…';
                try {
                    const res = await fetch('/api/license-credits.php', {
                        method: 'POST', credentials: 'same-origin',
                        headers: { 'Content-Type': 'application/json' },   // CSRF-Token setzt der globale Fetch-Interceptor
                        body: JSON.stringify({ work: wId }),
                    });
                    const data = await res.json().catch(() => ({}));
                    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
                    if (!data.credit) { notify.info('No © notice found on the score.'); return; }
                    await builder.fillNotice(data.credit);
                    notify.success('© notice read from the score — please check the line.');
                } catch (e) {
                    notify.error('Could not read the score: ' + e.message);
                } finally {
                    readBtn.disabled = false;
                    readBtn.textContent = orig;
                }
            });
        }).catch(e => logger.warn('[archive] license builder', e));
    }
    const firstYt = links.map(l => ytId(l.Url)).find(Boolean);
    if (firstYt) {
        const player = modal.querySelector('#dm-player');
        if (player) player.style.display = 'block';
    }
    // Die Abdunklung liefert ausschliesslich der modal-manager — `.modal` selbst ist
    // durchsichtig (styles/main.css).
    // Kein Schliessen per Backdrop-Klick (Standard): ungespeicherte Eingaben gingen sonst verloren.
    // Tell others who have this work open, and show who else has (a hint, nothing is locked)
    const stopPresence = showWhoElseIsHere('Works', wId, modal.querySelector(`.${name}-detail-body`) || modal.firstElementChild);
    modalManager.open(modal, { closeOnBackdrop: false, closeOnEsc: true, anchorToPrevious: false, onClose: el => {
        // Mit ✕/ESC aus dem Bearbeiten-Modus geschlossen: Geaendertes speichern statt verwerfen
        // (28.10.2026 gingen so eingefuegte Psalmverse verloren). Das Formular wird synchron
        // gelesen, bevor das Element unten entfernt wird.
        if (el.classList.contains('edit-mode') && modal._formBase
            && Object.keys(changedFields(collectArchiveFields(modal, p, quillVerses), modal._formBase)).length) {
            saveArchiveDetail(layout, modal, rec, wId, p, quillVerses, completion);
        }
        stopPresence();
        el.querySelectorAll('audio').forEach(a => a.pause());   // sonst spielt Audio detached weiter
        el.remove();
        router.clearParam('work', wId);
        // Über einem Sammelband geöffnet: der Link zeigt wieder auf den Band, der noch offen ist.
        if (opts.parentWorkId && document.body.contains(opts.parentModal)) router.setParam('work', opts.parentWorkId);
    } });
    router.setParam('work', wId);   // link to this entry: …?work=<id>

    const close = () => modalManager.close(modal);

    // Phase 3/Sammelband: data-open-work — öffnet das Modal des Ziel-Records ÜBER diesem (Nutzerwunsch
    // 09.10.2026: der Band bleibt offen, nach dem Schließen des Stücks ist man wieder im Band).
    // Layout anhand der CategoryID des ZIELS auflösen (Stück/Master kann andere Kategorie haben).
    modal.addEventListener('click', async e => {
        const openTarget = e.target.closest('[data-open-work]');
        if (openTarget) {
            e.preventDefault();
            const targetId = openTarget.dataset.openWork;
            if (targetId && String(targetId) !== String(wId)) {
                const targetRec = (dataService.get('Works') || []).find(w => String(w.id ?? w.WorksID) === String(targetId));
                const fallback = { '1': 'archive-choir', '2': 'archive-organ', '3': 'archive-orchestra', '4': 'archive-hymn', '5': 'archive-psalm', '6': 'archive-liturgy', '8': 'archive-instruments', '9': 'archive-alleluia', '12': 'archive-organ', '13': 'archive-organ-plus' };
                const targetCatId = targetRec ? String(getField(targetRec, 'CategoryID') ?? '') : '';
                const cats = dataService.get('Category') || [];
                const targetCat = cats.find(c => String(c.CategoryID ?? c.id) === targetCatId);
                const targetLayoutName = targetCat?.Modal || fallback[targetCatId] || null;
                const targetLayout = targetLayoutName ? (await loadLayout(targetLayoutName)) || layout : layout;
                await showArchiveDetail(targetLayout, targetId, { data, parentWorkId: wId, parentModal: modal });
            }
        }
    });

    // Phase 4: Edition-level Upload + View buttons
    if (layout.categoryId === 4) {
        // Docs-Leiste ausblenden, sobald die Hymnal-Tabelle mehrere Eintraege zeigt — Uploads
        // laufen dann pro Zeile. Beim Einzel-Eintrag bleibt die normale Upload-Leiste.
        if (sameHymnEntries(rec).length > 1) {
            const docsBar = modal.querySelector(`.${p}-docs`);
            if (docsBar) docsBar.style.display = 'none';
        }

        // „➕ New hymnal…" im Hymnal-Dropdown → direkt ein neues Hymnal anlegen (ohne Tab-Wechsel).
        modal.addEventListener('change', async e => {
            const sel = e.target.closest(`.${p}-ed-hymnal-sel`);
            if (!sel || sel.value !== '__new__') return;
            const nm = (prompt('New hymnal name:') || '').trim();
            if (!nm) { sel.value = ''; return; }
            try {
                const r = await fetch(`${API_BASE}?table=Hymnals`, {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ fields: { Name: nm } })
                });
                const d = await r.json().catch(() => ({}));
                const newId = d.data?.id || d.id;
                if (!r.ok || !newId) throw new Error('create failed');
                // hymnalsData + Cache aktualisieren
                const newH = { id: newId, HymnalsID: newId, Name: nm };
                hymnalsData.push(newH);
                try { const arr = dataService.get('Hymnals') || []; arr.push(newH); dataService.setLocalData('Hymnals', arr); } catch { /* ignore */ }
                // Neue Option in ALLE Hymnal-Selects (vor „➕ New hymnal…") einfügen + hier wählen.
                modal.querySelectorAll(`.${p}-ed-hymnal-sel`).forEach(s => {
                    const anchor = s.querySelector('option[value="__new__"]');
                    s.insertBefore(new Option(nm, String(newId)), anchor.nextSibling);
                });
                sel.value = String(newId);
                notify.success(`Hymnal “${nm}” added`);
            } catch (err) {
                logger.error('[archive] add hymnal', err);
                notify.error('Could not add hymnal');
                sel.value = '';
            }
        });

        modal.addEventListener('click', async e => {
            // ✏️ Inline-Edit aufklappen
            const editBtn = e.target.closest(`[data-ed-edit]`);
            if (editBtn) {
                const eid = editBtn.dataset.edEdit;
                const viewRow = modal.querySelector(`[data-ed-id="${eid}"]`);
                const editRow = modal.querySelector(`[data-ed-edit-id="${eid}"]`);
                if (viewRow) viewRow.style.display = 'none';
                if (editRow) editRow.style.display = '';
                return;
            }
            // ✗ Inline-Edit abbrechen
            const cancelBtn = e.target.closest(`[data-ed-cancel]`);
            if (cancelBtn) {
                const eid = cancelBtn.dataset.edCancel;
                const viewRow = modal.querySelector(`[data-ed-id="${eid}"]`);
                const editRow = modal.querySelector(`[data-ed-edit-id="${eid}"]`);
                if (editRow) editRow.style.display = 'none';
                if (viewRow) viewRow.style.display = '';
                return;
            }
            // ✓ Edition speichern
            const saveBtn = e.target.closest(`[data-ed-save]`);
            if (saveBtn) {
                const eid = saveBtn.dataset.edSave;
                const editRow = modal.querySelector(`[data-ed-edit-id="${eid}"]`);
                if (!editRow) return;
                saveBtn.disabled = true; saveBtn.textContent = '…';
                const fields = {};
                editRow.querySelectorAll('[data-field]').forEach(el => {
                    fields[el.dataset.field] = el.value || null;
                });
                try {
                    const r = await fetch(`${API_BASE}?table=Works&id=${eid}`, {
                        method: 'PUT',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ fields })
                    });
                    if (!r.ok) throw new Error('Save failed');
                    dataService.updateLocalRecord('Works', eid, fields);
                    // View-Zeile mit neuen Werten aktualisieren
                    const viewRow = modal.querySelector(`[data-ed-id="${eid}"]`);
                    if (viewRow) {
                        const hName = fields.HymnalsID
                            ? (hymnalsData.find(h => String(h.id ?? h.HymnalsID) === String(fields.HymnalsID))?.Name || '–')
                            : '–';
                        const tName = fields.TunesID ? (_tuneNameById?.get(String(fields.TunesID)) || '–') : '–';
                        const cells = viewRow.querySelectorAll('td');
                        if (cells[0]) cells[0].textContent = hName;
                        if (cells[1]) cells[1].textContent = fields['Hymnal Number'] || '–';
                        if (cells[2]) cells[2].textContent = tName;
                        if (cells[3]) cells[3].textContent = fields.Key || '–';
                    }
                    editRow.style.display = 'none';
                    if (viewRow) viewRow.style.display = '';
                    notify.success('Saved');
                } catch (err) {
                    notify.error('Save failed');
                    saveBtn.disabled = false; saveBtn.textContent = '✓ Save';
                }
                return;
            }
            // 📄 Scores einer Edition: ansehen UND hinzufuegen in einem Dialog
            const vwBtn = e.target.closest(`[data-ed-view]`);
            if (vwBtn) {
                const edId    = vwBtn.dataset.edView;
                const edTitle = vwBtn.dataset.edTitle || '';

                // Zaehler am Knopf nachziehen, wenn sich die Dateien geaendert haben
                const refreshCount = () => {
                    data.files = dataService.get('Files') || data.files || [];
                    filesData  = data.files;
                    const row = modal.querySelector(`[data-ed-id="${edId}"]`);
                    const btn = row?.querySelector(`[data-ed-view="${edId}"]`);
                    if (btn) btn.textContent = `📄 ${filesData.filter(f => String(getField(f, 'WorksID')) === String(edId)).length}`;
                };

                const openViewer = async () => {
                    const edFiles = (data.files || []).filter(f => String(getField(f, 'WorksID')) === String(edId));
                    await _showEditionFileViewer(edId, edFiles, p, data, {
                        title: edTitle,
                        // Ablegefeld im Dialog: Datei hineinziehen, dann fragt der Uploader den Typ ab.
                        upload: authService.canEditArchive() ? (closeViewer) => ({
                            workId:        edId,
                            title:         `${getField(rec, 'Title') || ''} — ${edTitle}`,
                            fileTypes:     fileTypesData || [],
                            allowedTypes:  layout.allowedFileTypes || [],
                            defaultTypeId: layout.defaultFileTypeId,
                            accentColor:   layout.accentColor,
                            onUploadComplete: () => {
                                data.files = dataService.get('Files') || [];
                                filesData  = data.files;
                                refreshCount();
                                closeViewer();
                                openViewer();          // Liste mit der neuen Datei neu zeichnen
                            }
                        }) : null,
                        onChanged: refreshCount
                    });
                };
                await openViewer();
            }
        });
    }

    // Sammelband: Stücke-Tabelle (Inhaltsverzeichnis) im Parent-Modal — Untereinträge
    // inline bearbeiten (Titel + Seiten), öffnen, löschen, neue Stücke anlegen.
    const hasPieces = worksData.some(w => {
        const pid = getField(w, 'ParentWorkID');
        return pid && String(pid) === String(wId);
    });
    // Stücke/Analyse laufen über den Stück-Editor (openPiecesEditor, 'existing') — gespeichert → Dialog neu öffnen.
    const openPieces = () => openArchivePiecesEditor({
        record: rec,
        onSaved: async ({ saved }) => {
            if (!saved) return;
            close();
            await showArchiveDetail(layout, wId, { ...opts, data: { ...data, works: dataService.get('Works') || data.works, files: dataService.get('Files') || data.files } });
        },
    });
    if (hasPieces) _injectCollectionPieces(modal, { p, name, wId, rec, openPieces });

    // 6. Edit mode toggle
    // Nur-Lese-Archiv (Permission `Archive` ohne Admin/Complete/MusicEditor): Bearbeiten- und
    // Löschen-Knopf raus, Edit-Modus bleibt gesperrt. Serverseitig gespiegelt in api/table-acl.php.
    const canEditArchive = authService.canEditArchive();
    if (!canEditArchive) {
        modal.classList.add('archive-readonly');
        modal.querySelectorAll('.btn-edit, .btn-delete, .btn-reanalyze').forEach(b => b.remove());
    }

    let quillVerses = null;
    let isEdit = false;
    let completion = null;   // ModalArchiveCompletion (Leiste: Vollständigkeit, Favorit/Bad)

    // Alle Archiv-Dialoge: Ja/Nein-Felder, die auf „–" stehen (Preferred, Bad, One & Done,
    // OLQA Archive, Archive, digital only), in der ANSICHT ausblenden — im
    // Bearbeiten-Modus bleiben sie stehen, sonst koennte man sie nicht mehr setzen.
    const hidesUnsetFlags = true;
    const refreshUnsetFlags = () => {
        const opusIn = modal.querySelector('#dm-opus');
        opusIn?.closest(`.${p}-field`)?.classList.toggle('is-unset', !opusIn.value.trim());
        if (!hidesUnsetFlags) return;
        modal.querySelectorAll(`.${p}-field > .view-only`).forEach(span => {
            const field = span.parentElement;
            if (field.querySelector('.edit-only')) {
                field.classList.toggle('is-unset', span.textContent.trim() === '\u2013');
            }
        });
        // Status-Block links: steht in der Ansicht nichts darin, auch die Überschrift ausblenden.
        modal.querySelectorAll(`.${p}-status-block`).forEach(block => {
            const shown = [...block.querySelectorAll(`.${p}-status-grid > .${p}-field`)]
                .some(f => !f.classList.contains('is-unset') && !f.classList.contains('edit-only'));
            block.classList.toggle('is-empty', !shown);
        });
        // Status unter den External Links (statusPosition 'links'): gleiche Regel, sonst bliebe die Überschrift allein stehen.
        modal.querySelectorAll(`.${p}-links-status`).forEach(block => {
            const shown = [...block.querySelectorAll(`:scope > .${p}-field`)]
                .some(f => !f.classList.contains('is-unset') && !f.classList.contains('edit-only'));
            block.classList.toggle('is-empty', !shown);
        });
    };

    // Opus: Eingabe sofort in den Standard bringen; steht im Titel eins, wandert es ins Feld
    // (dieselbe Regel setzt der Server beim Speichern durch — hier sieht man es gleich).
    {
        const titleIn = modal.querySelector('#dm-title');
        const opusIn = modal.querySelector('#dm-opus');
        opusIn?.addEventListener('change', () => { opusIn.value = normalizeOpus(opusIn.value); });
        titleIn?.addEventListener('change', () => {
            const { title, opus } = splitOpusFromTitle(titleIn.value);
            if (!opus) return;
            titleIn.value = title;
            if (opusIn) {
                opusIn.value = mergeOpus(opusIn.value, opus);
                opusIn.closest(`.${p}-field`)?.classList.remove('is-unset');
            }
            notify.info(`Opus moved out of the title: ${opus}`);
        });
    }

    // ★ Favorite und 👎 Bad schliessen sich gegenseitig aus (so war es in der Leiste auch).
    {
        const badBox = modal.querySelector('#dm-bad');
        const prefBox = modal.querySelector('#dm-preferred');
        if (badBox && prefBox) {
            badBox.addEventListener('change', () => { if (badBox.checked) prefBox.checked = false; });
            prefBox.addEventListener('change', () => { if (prefBox.checked) badBox.checked = false; });
        }
    }

    const setMode = editWanted => {
        const edit = canEditArchive && editWanted;
        isEdit = edit;
        modal.classList.toggle('edit-mode', edit);
        if (!edit) refreshUnsetFlags();
        // Inline-Edit-Zeilen der Editions-/Stücke-Tabellen ausnehmen — die haben
        // ihren eigenen ✏️-Flow und müssen auch im View-Modus bedienbar bleiben.
        // Ebenso die Zusatz-Bloecke der rechten Spalte (ModalArchiveCompletion: Choir-Anthem-Auswahl) —
        // die speichern sofort und gehoeren nicht zum Formular.
        modal.querySelectorAll('input, select, textarea').forEach(el => {
            if (el.closest(`.${p}-edition-edit-row`) || el.closest('.pc-edit-row') || el.closest('.adc-extra')) return;
            el.disabled = !edit;
        });
        if (quillVerses) quillVerses.enable(edit);
    };

    // 7. Initialize behaviors
    const ctx = {
        dlg: modal, prefix: p, layout,
        record: rec, workId: wId,
        worksData, composerData, categoryData,
        filesData, fileTypesData,
        externalLinksData, liturgicalUseData,
        hymnalsData, tunesData, languageData,
        isViewOnly: false,
        isArchive: true,
        accentColor: layout.accentColor,
        data,
        saveFn: () => saveArchiveDetail(layout, modal, rec, wId, p, quillVerses, completion, { refreshUnsetFlags, refreshReanalyzeBtn }),
        openPiecesEditor: openPieces,
        closeFn: close,
        getField,
        setEditMode: setMode,
        // Bearbeiten-Modus per Stift verlassen: Geaendertes speichern (wie Save), sonst nur umschalten.
        // Frueher verwarf der Stift still — das Formular zeigte die Eingabe weiter, die DB nicht.
        leaveEditMode: async () => {
            const changed = modal._formBase && Object.keys(changedFields(collectArchiveFields(modal, p, quillVerses), modal._formBase)).length;
            if (!changed) { setMode(false); return; }
            if (await saveArchiveDetail(layout, modal, rec, wId, p, quillVerses, completion, { refreshUnsetFlags, refreshReanalyzeBtn })) setMode(false);
        },
        getQuillVerses: () => quillVerses,
        setQuillVerses: (q) => { quillVerses = q; }
    };

    // „In Sammelband umwandeln" für jedes Archive-Werk verfügbar machen (idempotent;
    // gespeicherte Layouts führen das Behavior noch nicht, migrate läuft nur im Editor).
    layout.behaviors = layout.behaviors || [];
    if (!layout.behaviors.some(b => (typeof b === 'string' ? b : b.name) === 'archive-promote-collection')) {
        layout.behaviors.push({ name: 'archive-promote-collection' });
    }
    // "Last changed … by …" in the footer of every work dialog (behaviors/last-changed.js)
    if (!layout.behaviors.some(b => (typeof b === 'string' ? b : b.name) === 'last-changed')) {
        layout.behaviors.push({ name: 'last-changed' });
    }
    // Feldköpfe einer Rasterzeile gleich hoch, wenn einer umbricht (behaviors/label-row-align.js, 15.12.2026)
    if (!layout.behaviors.some(b => (typeof b === 'string' ? b : b.name) === 'label-row-align')) layout.behaviors.push({ name: 'label-row-align' });

    if (layout.behaviors?.length) {
        await initBehaviors(layout.behaviors, ctx);
    }

    // 8. Core button handlers
    modal.querySelector('.close-btn').onclick = close;
    modal.querySelector('.btn-cancel').onclick = () => setMode(false);
    modal.querySelector('.btn-save').onclick = async () => {
        await saveArchiveDetail(layout, modal, rec, wId, p, quillVerses, completion, { refreshUnsetFlags, refreshReanalyzeBtn });
    };

    // Re-Analyze (AI): re-runs the book-upload analysis on the entry's existing PDF.
    // Visibility is re-evaluated on demand (ctx.refreshReanalyzeBtn) so the button
    // also appears right after a PDF is uploaded later, without reopening the modal.
    const reBtn = modal.querySelector('.btn-reanalyze');
    const workPdfs = () => (data.files || []).filter(f =>
        String(f.WorksID) === String(wId) && (f.FileName || '').toLowerCase().endsWith('.pdf'));
    // Fertig abgehakte Werke brauchen keine KI mehr: 🪄 Re-analyze verschwindet, sobald „Completed"
    // gesetzt ist (Haken im Bearbeiten-Modus). 📚 bleibt — ein fertiges Werk kann sich trotzdem als
    // Sammelband herausstellen (BWV 140), und bei Bänden ist es der Weg zu „Edit pieces".
    const isWorkDone = () => {
        const box = modal.querySelector('#dm-completed');
        return box ? box.checked : !!getField(rec, 'Completed');
    };
    const refreshReanalyzeBtn = () => {
        const done = isWorkDone();
        if (reBtn) reBtn.hidden = done || workPdfs().length === 0;
    };
    if (reBtn) {
        reBtn.onclick = async () => {
            const pdfs = workPdfs();
            if (!pdfs.length) { notify.warning('No PDF found for the entry.'); return; }
            const { openReAnalyzeArchive } = await import('/modale/ReAnalyzeArchive.js');
            openReAnalyzeArchive({
                modal,
                record: rec,
                workId: wId,
                prefix: p,
                files: pdfs,
                fileTypesData,
                worksData,
                composerData,
                setEditMode: setMode,
            });
        };
        refreshReanalyzeBtn();
    }
    ctx.refreshReanalyzeBtn = refreshReanalyzeBtn;
    refreshReanalyzeBtn();          // 📚 Pieces/analyze haengt ein Behavior ein — hier steht es schon

    // "Liturgical Year — Assigned Sundays" läuft jetzt als Behavior
    // archive-liturgical-occasions (via Layout-JSON gesteuert, nicht mehr hart per CategoryID).

    // Tune-Dropdown: neuen Tune inline anlegen (+ New)
    const tuneNewBtn = modal.querySelector('#dm-tune-new');
    const tuneSelect = modal.querySelector('#dm-tune');
    if (tuneNewBtn && tuneSelect) {
        tuneNewBtn.onclick = async () => {
            const name = (window.prompt('New tune name:') || '').trim();
            if (!name) return;
            const dup = [...tuneSelect.options].find(o => o.textContent.trim().toLowerCase() === name.toLowerCase());
            if (dup) { tuneSelect.value = dup.value; return; }
            try {
                const res = await dataService.create('Tunes', { Tune: name });
                const newId = res?.id ?? res?.data?.[0]?.id;
                if (!newId) throw new Error('keine ID');
                const newRec = { id: newId, TunesID: newId, Tune: name };
                dataService.insertLocalRecord?.('Tunes', newRec);
                tunesData.push(newRec);
                const opt = document.createElement('option');
                opt.value = String(newId);
                opt.textContent = name;
                const after = [...tuneSelect.options].find(o =>
                    o.textContent.localeCompare(name, undefined, { sensitivity: 'base' }) > 0);
                tuneSelect.insertBefore(opt, after || null);
                tuneSelect.value = String(newId);
                notify.success(`Tune "${name}" created`);
            } catch (e) {
                logger.error('[archive-tune] create failed:', e);
                notify.error('Could not create tune');
            }
        };
    }

    // Category switcher: change CategoryID → save current edits + reopen with new layout
    const catSwitch = modal.querySelector('#dm-category-switch');
    if (catSwitch) {
        catSwitch.addEventListener('change', async () => {
            const newCatId = parseInt(catSwitch.value);
            const oldCatId = parseInt(catSwitch.dataset.current);
            if (!newCatId || newCatId === oldCatId) return;

            const newCat = (data.category || []).find(c => parseInt(c.CategoryID) === newCatId);
            const newCatLabel = newCat?.Category || `#${newCatId}`;
            const fallback = { '1': 'archive-choir', '2': 'archive-organ', '3': 'archive-orchestra', '4': 'archive-hymn', '5': 'archive-psalm', '6': 'archive-liturgy', '8': 'archive-instruments', '9': 'archive-alleluia', '12': 'archive-organ', '13': 'archive-organ-plus' };
            const newLayoutName = newCat?.Modal || fallback[String(newCatId)] || 'archive-hymn';

            // Gleiches Layout (z. B. Organ ↔ Piano, Liturgy-Unterrubriken): nichts speichern, nicht
            // neu öffnen — nur die Feld-Regeln live umschalten. CategoryID geht mit „Save" raus.
            if (newLayoutName === layout.name && completion) {
                completion.setCategory(newCatId);
                const badge = modal.querySelector(`.${name}-detail-header .cat-badge`);
                if (badge) badge.textContent = newCatLabel;
                return;
            }

            const ok = await confirm({
                title: 'Switch category',
                message: `Switch layout to "${newCatLabel}"? Current entries will be saved.`,
                confirmText: 'Switch'
            });
            if (!ok) {
                catSwitch.value = String(oldCatId);
                return;
            }

            /* The new CategoryID plus the fields edited so far (only those, as in
               saveArchiveDetail), checked the same way against what someone else saved. */
            const changed = { ...changedFields(collectArchiveFields(modal, p, quillVerses), modal._formBase), CategoryID: newCatId };

            try {
                const outcome = await saveChangedFields({
                    table: 'Works', id: wId, changed, stored: storedValues,
                    describe: key => describeArchiveField(modal, key),
                    whoIs: email => nameForEmail(dataService, email),
                });
                if (outcome.gone) {
                    dataService.removeLocalRecord('Works', wId);
                    notify.warning('This entry has been deleted by someone else. Your change could not be saved.');
                    close();
                    window.dispatchEvent(new CustomEvent('worksData-updated', { detail: { WorksID: wId } }));
                    return;
                }
                // Cancelled, or the category someone else chose stays: no switch, the form is kept
                if (outcome.cancelled || !('CategoryID' in outcome.saved)) {
                    if (!outcome.cancelled) {
                        dataService.updateLocalRecord('Works', wId, outcome.saved);
                        Object.assign(modal._formBase, outcome.saved);
                        for (const [key, theirs] of Object.entries(outcome.taken)) {
                            if (key === 'CategoryID') continue;
                            setArchiveField(modal, key, theirs, quillVerses);
                            modal._formBase[key] = collectArchiveFields(modal, p, quillVerses)[key];
                        }
                        notify.warning('Category not switched: someone else has changed it.');
                    } else {
                        notify.warning('Not saved. Your changes are still in the form.');
                    }
                    catSwitch.value = String(oldCatId);
                    return;
                }
                const payload = outcome.saved;
                dataService.updateLocalRecord('Works', wId, payload);
                // Sammelband: Stuecke mit der alten Kategorie ziehen mit
                if (!rec.ParentWorkID) await moveCollectionPieces({ albumId: wId, newCategoryId: newCatId, oldCategoryId: oldCatId });
                window.dispatchEvent(new CustomEvent('worksData-updated', { detail: { WorksID: wId } }));

                close();

                const newLayout = await loadLayout(newLayoutName);
                if (newLayout) {
                    await showArchiveDetail(newLayout, wId, { editMode: true });
                } else {
                    notify.warning(`Layout "${newLayoutName}" not found`);
                }
            } catch (e) {
                logger.error('[Archive] Category switch failed', e);
                notify.error('Category switch failed');
                catSwitch.value = String(oldCatId);
            }
        });
    }

    // 8b. Vollständigkeit (Regeln der Kategorie), Favorit/Bad — VOR setMode,
    // damit nachgerüstete Felder den Bearbeiten-Zustand mitbekommen.
    try {
        completion = mountArchiveCompletion({
            modal, prefix: p, layout, record: rec,
            header: modal.querySelector(`.${name}-detail-header`),
            left: modal.querySelector(`.${p}-left`),
            renderField: (type) => generateFieldHtml({ id: type, type }, p, renderOpts),
            setEditMode: setMode,
        });
    } catch (err) {
        logger.error('[archive] completion strip failed:', err);
    }

    /* The form as the record fills it, read once everything that builds it has run (behaviors,
       the verses editor, fields the completion strip adds) and before anyone can edit. Whatever
       is filled in afterwards, by hand or by the analysis, differs from this and is saved. */
    modal._formBase = collectArchiveFields(modal, p, quillVerses);
    modal._stored = storedValues;

    // 9. Set initial mode
    setMode(opts.editMode || false);

    // 10. Duration auto-format
    const durationInput = modal.querySelector('#dm-duration');
    if (durationInput) {
        durationInput.addEventListener('blur', () => {
            let val = durationInput.value.trim();
            if (val && /^\d+$/.test(val)) durationInput.value = val + ':00';
        });
    }

    return { close, modal };
}

/**
 * Save archive detail modal data.
 */
// hooks: Ansicht-Helfer aus dem Dialog (refreshUnsetFlags, refreshReanalyzeBtn) — sie leben in dessen
// Closure; ohne Durchreichen warf das Speichern am Ende „Can't find variable: refreshUnsetFlags".
/** Label of the archive-dialog field stored under `dbKey` and how to show one of its values. */
function describeArchiveField(modal, dbKey) {
    if (dbKey === 'Verses') return { label: 'Verses', show: v => stripHtml(v || '') };
    if (dbKey === 'CategoryID') return { label: 'Category', show: v => categoryData.find(c => String(c.id ?? c.CategoryID) === String(v))?.Category || (v ?? '') };
    const el = modal.querySelector(`[data-db-key="${dbKey}"]`);
    const label = el?.closest('[class*="-field"]')?.querySelector('label')?.textContent.trim() || dbKey;
    if (el?.type === 'checkbox') return { label, show: v => (v && v !== '0' ? 'Yes' : 'No') };
    if (el?.tagName === 'SELECT') {
        return { label, show: v => (v === null || v === undefined || v === '' ? '' : ([...el.options].find(o => o.value === String(v))?.textContent.trim() || String(v))) };
    }
    if (dbKey === 'Duration') return { label, show: v => (v ? formatDurationForDisplay(v) : '') };
    return { label, show: v => (v === null || v === undefined ? '' : String(v)) };
}

/** Puts a stored value into the archive-dialog field for `dbKey` (the reverse of collectArchiveFields). */
function setArchiveField(modal, dbKey, value, quillVerses) {
    if (dbKey === 'Verses') {
        // Through the editor's own conversion, which keeps its formats and drops everything else
        // in the markup: this is text another person saved.
        if (quillVerses) quillVerses.setContents(quillVerses.clipboard.convert({ html: value || '' }), 'silent');
        return;
    }
    const el = modal.querySelector(`[data-db-key="${dbKey}"]`);
    if (!el) return;
    if (el.type === 'checkbox') el.checked = !!value && value !== '0';
    else if (dbKey === 'Duration') el.value = value ? formatDurationForDisplay(value) : '';
    else el.value = value === null || value === undefined ? '' : String(value);
}

/** Reads every field of the archive dialog that is stored on the work (Works). */
function collectArchiveFields(modal, p, quillVerses) {
    const payload = {};

    // Collect all fields with data-db-key
    modal.querySelectorAll('[data-db-key]').forEach(el => {
        const dbKey = el.dataset.dbKey;
        if (el.type === 'checkbox') {
            payload[dbKey] = el.checked ? 1 : 0;
        } else if (el.type === 'hidden') {
            payload[dbKey] = el.value || null;
        } else if (el.tagName === 'SELECT') {
            payload[dbKey] = el.value || null;
        } else if (el.tagName === 'TEXTAREA') {
            payload[dbKey] = el.value.trim() || null;
        } else {
            payload[dbKey] = el.value.trim() || null;
        }
    });

    // Duration formatting
    if (payload.Duration !== undefined && payload.Duration) {
        payload.Duration = formatDurationForNinox(payload.Duration);
    }

    // Opus im Standard („Op. 65 No. 2", src/core/opus.js) — der Server prueft es noch einmal
    if (payload.Opus) payload.Opus = normalizeOpus(payload.Opus);

    // Quill verses
    if (quillVerses) {
        payload.Verses = quillVerses.root.innerHTML;
    }

    // Tags-Selector im Edit-Modal speichert NUR LiturgicalUse-IDs als ARRAY.
    // Backend (sql-client.php) schreibt sie in die M:N-Tabelle WorkLiturgicalUse.
    // `Works.Tags` (varchar) bleibt unangetastet — freies Tag-Feld für Music-Select.
    const tagEls = modal.querySelectorAll(`#dm-tags .${p}-tag.active`);
    if (modal.querySelector('#dm-tags')) {
        payload.LiturgicalUse = [...tagEls].map(t => Number(t.dataset.id)).filter(n => n > 0);
    }

    // Completed (manueller Haken „fertig") setzt nur der ✓-Done-Schalter, nie das Formular.
    delete payload.Completed;

    return payload;
}

async function saveArchiveDetail(layout, modal, rec, workId, p, quillVerses, completion = null, hooks = {}) {
    const name = layout.name;
    // Doppelklick / „Save & next" während ein Speichern läuft → nicht zweimal schreiben
    if (modal.dataset.saving === '1') return false;

    /* `payload` is the whole form and drives the view updates below. What goes to the server
       (`changed`) is only what reads differently than when the form was filled or last saved
       (modal._formBase, src/core/form-changes.js): a field nobody touched here is not written
       back, so it cannot undo someone else's change. */
    let payload = collectArchiveFields(modal, p, quillVerses);
    const changed = changedFields(payload, modal._formBase);

    // Kategorie im gleichen Layout live umgeschaltet (ModalArchiveCompletion) → mitspeichern.
    if (completion?.categoryChanged()) payload.CategoryID = changed.CategoryID = parseInt(completion.categoryId(), 10) || null;

    modal.dataset.saving = '1';
    try {
        const previousCategoryId = rec.CategoryID;
        if (Object.keys(changed).length) {
            /* The save names the values the form was filled with. If someone else has changed
               one of these fields since, nothing is written and the user decides whose value
               stays (src/core/save-conflict.js). */
            const outcome = await saveChangedFields({
                table: 'Works', id: workId, changed, stored: modal._stored || { ...rec },
                describe: key => describeArchiveField(modal, key),
                whoIs: email => nameForEmail(dataService, email),
            });
            if (outcome.gone) {
                dataService.removeLocalRecord('Works', workId);
                notify.warning('This entry has been deleted by someone else. Your change could not be saved.');
                modalManager.close(modal);
                window.dispatchEvent(new CustomEvent('worksData-updated', { detail: { WorksID: workId } }));
                return false;
            }
            if (outcome.cancelled) {
                notify.warning('Not saved. Your changes are still in the form.');
                return false;
            }
            for (const key of Object.keys(changed)) if (!(key in outcome.saved)) delete changed[key];
            // Fields where the other value stays: show it in the form, and start from it
            for (const [key, theirs] of Object.entries(outcome.taken)) setArchiveField(modal, key, theirs, quillVerses);
            payload = collectArchiveFields(modal, p, quillVerses);
            if (changed.CategoryID !== undefined) payload.CategoryID = changed.CategoryID;
            if (modal._formBase) {
                Object.assign(modal._formBase, changed);
                for (const key of Object.keys(outcome.taken)) modal._formBase[key] = payload[key];
            }
        }
        dataService.updateLocalRecord('Works', workId, changed);
        // Kategorie eines Sammelbands live umgeschaltet → Stuecke mit der alten Kategorie ziehen mit
        if (payload.CategoryID != null && !rec.ParentWorkID && String(payload.CategoryID) !== String(previousCategoryId ?? '')) {
            await moveCollectionPieces({ albumId: workId, newCategoryId: payload.CategoryID, oldCategoryId: previousCategoryId });
        }
        Object.assign(rec, payload);
        completion?.afterSave({});

        // Update header title
        if (payload.Title) {
            const h2 = modal.querySelector(`.${name}-detail-header h2`);
            if (h2) h2.textContent = payload.Title;
        }

        // Update tags view: payload.LiturgicalUse ist nun ein Array von IDs
        if (layout.hasTags) {
            const viewTags = modal.querySelector('#dm-tags-view');
            if (viewTags) {
                const ids = new Set((payload.LiturgicalUse || []).map(String));
                viewTags.querySelectorAll(`.${p}-tag`).forEach(tag => {
                    tag.classList.toggle('active', ids.has(String(tag.dataset.id || '')));
                });
                const emptyDash = viewTags.querySelector('.tags-empty');
                if (emptyDash) emptyDash.textContent = ids.size ? '' : '\u2013';
            }
        }

        // Update preferred view
        if (layout.hasPreferred && payload.Preferred !== undefined) {
            const prefView = modal.querySelector('.dm-preferred-view');
            if (prefView) prefView.textContent = payload.Preferred ? '\u2605 Yes' : '\u2013';
        }

        // Chor: „Bad"/„Done" in der Ansicht nachziehen
        if (payload.Disliked !== undefined) {
            const badView = modal.querySelector('.dm-bad-view');
            if (badView) badView.textContent = payload.Disliked ? '👎 Bad' : '–';
        }

        if (payload.OLQAArchive !== undefined) {
            const olqaView = modal.querySelector('.dm-olqa-archive-view');
            if (olqaView) olqaView.textContent = payload.OLQAArchive ? '✅ Yes' : '–';
        }

        if (payload.CopyrightText !== undefined) {
            const crView = modal.querySelector('.dm-copyright-view');
            if (crView) crView.textContent = payload.CopyrightText || '\u2013';
        }
        if (payload.LicenseSource !== undefined) {
            const licView = modal.querySelector('.dm-license-view');
            if (licView) licView.textContent = licenseViewText(payload.LicenseSource || '', payload.LicenseNumber || '');
        }

        // Update archive view
        if (layout.hasArchive && payload.Archived !== undefined) {
            const archView = modal.querySelector('.dm-archived-view');
            if (archView) {
                const loc = payload.ArchiveLocation || '';
                archView.textContent = payload.Archived
                    ? `\u2705 Yes${loc ? ' \u2014 ' + loc : ''}`
                    : '\u2013';
            }
        }

        // Exit edit mode
        modal.classList.remove('edit-mode');
        hooks.refreshUnsetFlags?.();
        hooks.refreshReanalyzeBtn?.();
        modal.querySelectorAll('input, select, textarea').forEach(el => { if (!el.closest('.adc-extra')) el.disabled = true; });
        if (quillVerses) quillVerses.enable(false);

        window.dispatchEvent(new CustomEvent('worksData-updated', { detail: { WorksID: workId } }));
        notify.success('Saved');
        return true;
    } catch (error) {
        logger.error(`[${layout.badge}Detail] Save error:`, error);
        notify.error(`Failed to save changes${error?.message ? ': ' + error.message : ''}`);
        return false;
    } finally {
        delete modal.dataset.saving;
    }
}

// ── Sammelband-Stücke: Inhaltsverzeichnis im Parent-Modal ─────────────────────
// Nur Anzeige (Titel öffnet das Stück, Seiten). Bearbeiten — Seiten, Titel, Pflichtfelder,
// neue/gelöschte Stücke, KI-Inhaltsverzeichnis — läuft seit 13.09.2026 ausschließlich über den
// Stück-Editor (openPiecesEditor, 'existing'), damit es nur EINEN Weg gibt.
function _injectCollectionPieces(modal, { p, name, wId, rec, openPieces }) {
    const body = modal.querySelector(`.${name}-detail-body`);
    if (!body) return;
    _ensurePiecesStyle();

    const section = document.createElement('div');
    section.className = 'arch-pieces';
    // Sammelband (Nutzerwunsch 09.10.2026): Inhaltsverzeichnis direkt unter den Feldern in der linken
    // Spalte (neben der Notenvorschau, deshalb schmaler), der Scores-Block rutscht ans Ende des Dialogs.
    const left = body.querySelector(`.${p}-left`);
    if (left) { section.classList.add('arch-pieces--inline'); left.appendChild(section); }
    else body.appendChild(section);
    // Scores-Block unter die Notenvorschau (zweite Spalte des Rasters); ohne Vorschau ans Ende des Dialogs.
    const docs = body.querySelector(`.${p}-docs`);
    const previewCol = body.querySelector(`.${p}-preview-col`);
    if (docs && previewCol) previewCol.appendChild(docs);
    else if (docs) body.appendChild(docs);

    const pieces = (dataService.get('Works') || [])
        .filter(w => {
            const pid = getField(w, 'ParentWorkID');
            return pid && String(pid) === String(wId);
        })
        .sort((a, b) => {
            const pa = parseInt(getField(a, 'PageStart')) || 99999;
            const pb = parseInt(getField(b, 'PageStart')) || 99999;
            if (pa !== pb) return pa - pb;
            return (getField(a, 'Title') || '').localeCompare(getField(b, 'Title') || '');
        });
    // Kategorie je Stueck: nur, wenn Stuecke anders einsortiert sind als der Band — z. B. ein
    // Graduale-Sonntag, dessen Gesaenge in Introit / Gradual / Alleluia / Offertory / Communion liegen.
    // Bei gewoehnlichen Sammelbaenden tragen alle die Band-Kategorie, die Spalte waere nur Rauschen.
    const cats = dataService.get('Category') || [];
    const catLabel = (cid) => {
        const c = cats.find(x => String(x.id ?? x.CategoryID) === String(cid));
        return c ? categoryDisplayLabel(c).replace(/^↳\s*/, '') : '';
    };
    const bandCat = String(getField(rec, 'CategoryID') || '');
    const showCat = pieces.some(w => String(getField(w, 'CategoryID') || '') !== bandCat);
    const rows = pieces.map((w, i) => {
        const id = String(w.id ?? w.WorksID ?? '');
        // Opus vor dem Titel wie in der Archivliste („BWV 531, Praeludium in C") — Nutzerwunsch 09.10.2026
        const opus = String(getField(w, 'Opus') || '').trim();
        const rawTitle = getField(w, 'Title') || 'Untitled';
        const title = opus && !rawTitle.toLowerCase().includes(opus.toLowerCase()) ? `${opus}, ${rawTitle}` : rawTitle;
        const ps = getField(w, 'PageStart') || '';
        const pe = getField(w, 'PageEnd') || '';
        const done = Number(getField(w, 'Completed')) === 1 || getField(w, 'Completed') === true;
        return `
            <tr class="pc-view-row" data-pc-id="${escapeAttr(id)}">
                <td class="pc-num">${i + 1}</td>
                <td><a href="#" class="pc-title" data-open-work="${escapeAttr(id)}">${esc(title)}</a></td>
                ${showCat ? `<td class="pc-cat"><span>${esc(catLabel(getField(w, 'CategoryID')))}</span></td>` : ''}
                <td class="pc-pages">${ps ? `p. ${esc(String(ps))}${pe ? '–' + esc(String(pe)) : ''}` : '–'}</td>
                <td class="pc-state" title="${done ? 'Done' : 'Open'}">${done ? '✓' : '•'}</td>
            </tr>`;
    }).join('');
    section.innerHTML = `
        <div class="pc-head">
            <span>📚 Contents — ${pieces.length} piece${pieces.length !== 1 ? 's' : ''}</span>
            ${authService.canEditArchive() ? '<button type="button" class="pc-add" data-pc-editor>✏️ Edit pieces</button>' : ''}
        </div>
        <table class="pc-table">
            <thead><tr><th>#</th><th>Title</th>${showCat ? '<th>Category</th>' : ''}<th>Pages</th><th></th></tr></thead>
            <tbody>${rows}</tbody>
        </table>`;
    section.querySelector('[data-pc-editor]')?.addEventListener('click', () => openPieces?.());
}

function _ensurePiecesStyle() {
    if (document.getElementById('arch-pieces-style')) return;
    const style = document.createElement('style');
    style.id = 'arch-pieces-style';
    style.textContent = `
        .arch-pieces { margin: 4px 20px 16px; }
        .arch-pieces.arch-pieces--inline { margin: 6px 0 0; }
        .arch-pieces .pc-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; font-size: 12px; font-weight: 600; color: #555; text-transform: uppercase; letter-spacing: 0.5px; }
        .arch-pieces .pc-add { border: 1px solid var(--brand-line); background: var(--brand-softer); color: var(--brand-dark); border-radius: 6px; padding: 4px 10px; font-size: 12px; cursor: pointer; }
        .arch-pieces .pc-add:hover { background: var(--brand-soft); }
        .arch-pieces .pc-table { width: 100%; border-collapse: collapse; font-size: 13px; background: #fff; border: 1px solid #e0e0e0; border-radius: 8px; overflow: hidden; }
        .arch-pieces .pc-table th { padding: 7px 10px; background: #f5f7fa; color: #666; font-size: 11px; text-transform: uppercase; letter-spacing: 0.5px; text-align: left; border-bottom: 1px solid #e0e0e0; }
        .arch-pieces .pc-table td { padding: 7px 10px; border-bottom: 1px solid #f0f0f0; color: #333; }
        .arch-pieces .pc-table tr:last-child td { border-bottom: none; }
        .arch-pieces .pc-num { width: 32px; color: #64748b; }
        .arch-pieces .pc-title { color: #1e293b; text-decoration: none; font-weight: 500; }
        .arch-pieces .pc-title:hover { color: var(--brand-dark); text-decoration: underline; }
        .arch-pieces .pc-pages { white-space: nowrap; color: #64748b; }
        .arch-pieces .pc-cat span { display: inline-block; padding: 1px 8px; border-radius: 10px; background: #f1f5f9; color: #475569; font-size: 11.5px; white-space: nowrap; }
        .arch-pieces .pc-state { width: 28px; text-align: center; color: var(--green, #16a34a); }
        .arch-pieces .pc-view-row .pc-state[title^="Required"] { color: var(--amber, #d97706); }
    `;
    document.head.appendChild(style);
}

// ── Phase 4: Datei-Viewer für eine Edition ────────────────────────────────────
// Volle Funktionalität wie archive-documents: Hinzufuegen, Type-Edit, PDF-View, Annotate, Delete.
// opts: { title, upload(closeFn)|null, onChanged() } — upload liefert die Uploader-Konfiguration
// fuer das Ablegefeld unter der Liste, damit Ansehen und Hinzufuegen an EINER Stelle sitzen.
async function _showEditionFileViewer(edId, files, p, data, opts = {}) {
    const _e = s => String(s || '').replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
    const allFileTypes = data.filetypes || [];
    const getTypeName = ftId => {
        if (!ftId) return 'Doc';
        const ft = allFileTypes.find(t => String(t.id ?? t.TypeID) === String(ftId));
        return ft?.Type || 'Doc';
    };

    const rowsHtml = files.length
        ? files.map(f => {
            const lower   = (f.FileName || '').toLowerCase();
            const isPdf   = lower.endsWith('.pdf');
            const isVideo = /\.(mp4|m4v|mov|webm)$/.test(lower);
            const isAudio = /\.(mp3|m4a|wav|ogg|aac)$/.test(lower) || isVideo;
            const fileId  = String(f.FilesID ?? f.id ?? '');
            const dlUrl   = `/src/server/download.php?worksId=${f.WorksID}&file=${encodeURIComponent(f.FileName)}`;
            const typeId  = String(f.FileTypes ?? '');
            return `<div class="${p}-att-row" data-fileid="${fileId}">
                <span class="type">${_e(getTypeName(f.FileTypes))}</span>
                <button class="edit-type-btn" data-fileid="${fileId}" data-filename="${_e(f.FileName)}" data-typeid="${typeId}" title="Change type">✏️</button>
                <a class="att-link" href="${dlUrl}" target="_blank" title="${_e(f.FileName)}">${_e(shortScoreFileLabel(f, getTypeName(f.FileTypes),
                    (data.works || []).find(w => String(w.id ?? w.WorksID) === String(f.WorksID))?.Title || opts.title))}</a>
                ${isPdf ? `<button class="pdf-view-btn" data-works-id="${f.WorksID}" data-filename="${_e(f.FileName)}" title="View PDF">👁️</button>
                            <button class="pdf-edit-btn" data-works-id="${f.WorksID}" data-filename="${_e(f.FileName)}" title="Annotate PDF">✏️</button>` : ''}
                ${isAudio ? `<button class="audio-toggle-btn" data-fileid="${fileId}" title="Play">▶️</button>` : ''}
                ${mayDeleteWorkFiles(f.WorksID) ? `<button class="del-btn" data-file="${_e(f.FileName)}" data-fileid="${fileId}">🗑️</button>` : ''}
                ${isAudio ? `<div class="audio-player-wrap" data-fileid="${fileId}" style="display:none;flex-basis:100%;margin-top:6px;">
                    ${isVideo
                        ? `<video controls preload="metadata" playsinline style="width:100%;max-height:360px;background:#000;border-radius:4px;" src="${dlUrl}"></video>`
                        : `<audio controls preload="none" style="width:100%;" src="${dlUrl}"></audio>`}
                </div>` : ''}
            </div>`;
        }).join('')
        : '<p style="color:#999;padding:12px">No documents</p>';

    const sub = document.createElement('div');
    sub.className = `modal ${p}-sub-modal`;
    sub.innerHTML = `
        <div class="${p}-sub-box${opts.upload ? ` ${p}-sub-has-drop` : ''}">
            <div class="${p}-sub-header">
                <h3>Scores (${files.length})${opts.title ? ` — ${_e(opts.title)}` : ''}</h3>
                <button class="close-btn" style="background:none;border:none;font-size:20px;cursor:pointer;">×</button>
            </div>
            <div class="${p}-sub-cols">
                <div class="${p}-sub-body">${rowsHtml}</div>
                ${opts.upload ? `<div class="${p}-sub-drop file-uploader-compact" id="edDrop"></div>` : ''}
            </div>
        </div>`;
    document.body.appendChild(sub);

    const { modalManager: mm } = await import('/src/components/modal-manager.js');
    // Das Modal darunter wird abgedunkelt — sonst strahlt es durch (User-Wunsch).
    mm.open(sub, { closeOnBackdrop: true, closeOnEsc: true, onClose: el => {
        el.querySelectorAll('audio').forEach(a => a.pause());
        el.remove();
    } });
    sub.querySelector('.close-btn').onclick = () => mm.close(sub);

    const dropHost = sub.querySelector('#edDrop');
    if (dropHost) {
        dropHost.id = `edDrop-${edId}-${Date.now()}`;
        const { createFileUploader } = await import('/src/components/FileUploader.js');
        createFileUploader({ container: dropHost, ...opts.upload(() => mm.close(sub)) });
    }

    // Nur-Lese-Archiv: Typ ändern / annotieren / löschen entfernen — Ansehen und
    // Herunterladen bleiben. (Das Sub-Modal hängt an <body>, greift also nicht auf
    // die .archive-readonly-Klasse des Detail-Modals zu.)
    if (!authService.canEditArchive()) {
        sub.querySelectorAll('.edit-type-btn, .pdf-edit-btn, .del-btn').forEach(b => b.remove());
    }

    // PDF view (Auge) → schlanke Vorschau (wie Service-Modal); annotate (Stift) → Annotator
    const openPdf = async (btn, viewOnly) => {
        const worksId = btn.dataset.worksId;
        const fileName = btn.dataset.filename;
        try {
            if (viewOnly) {
                // Wie bei den Chorstuecken (behaviors/archive.js): Vorschau mit Drehen/Zuschneiden/
                // Seiten loeschen, sofern das Archiv bearbeitet werden darf.
                const { PdfPreviewSimple } = await import('/src/components/PdfPreviewSimple.js');
                new PdfPreviewSimple().showForFile(worksId, fileName, fileName, { tools: authService.canEditArchive(), onChanged: opts.onChanged });
            } else {
                const { PdfAnnotator } = await import('/src/components/PdfAnnotator.js');
                await new PdfAnnotator().showForWork(worksId, fileName, false);
            }
        } catch {
            window.open(`/src/server/download.php?worksId=${worksId}&file=${encodeURIComponent(fileName)}`, '_blank');
        }
    };
    sub.querySelectorAll('.pdf-view-btn').forEach(btn => { btn.onclick = () => openPdf(btn, true); });
    sub.querySelectorAll('.pdf-edit-btn').forEach(btn => { btn.onclick = () => openPdf(btn, false); });
    // Klick auf den Dateinamen einer PDF oeffnet dieselbe Vorschau wie das Auge (statt Download);
    // mit Cmd/Strg/Shift/Mittelklick bleibt der neue Tab moeglich.
    sub.querySelectorAll(`.${p}-att-row`).forEach(row => {
        const eye = row.querySelector('.pdf-view-btn');
        const link = row.querySelector('.att-link');
        if (!eye || !link) return;
        link.addEventListener('click', (e) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.button === 1) return;
            e.preventDefault();
            openPdf(eye, true);
        });
    });

    // Audio toggle
    sub.querySelectorAll('.audio-toggle-btn').forEach(btn => {
        btn.onclick = () => {
            const wrap = sub.querySelector(`.audio-player-wrap[data-fileid="${btn.dataset.fileid}"]`);
            if (!wrap) return;
            const isOpen = wrap.style.display !== 'none';
            sub.querySelectorAll('.audio-player-wrap').forEach(w => { w.style.display = 'none'; w.querySelector('audio,video')?.pause(); });
            sub.querySelectorAll('.audio-toggle-btn').forEach(b => { b.textContent = '▶️'; });
            if (!isOpen) { wrap.style.display = 'block'; btn.textContent = '⏸️'; wrap.querySelector('audio,video')?.play().catch(()=>{}); }
        };
    });

    // Edit file type
    sub.querySelectorAll('.edit-type-btn').forEach(btn => {
        btn.onclick = () => {
            const row = btn.closest(`.${p}-att-row`);
            const typeSpan = row.querySelector('.type');
            const link = row.querySelector('.att-link');
            const oldFile = btn.dataset.filename;
            const oldTypeId = String(btn.dataset.typeid || '');
            const oldTypeName = allFileTypes.find(t => String(t.id ?? t.TypeID) === oldTypeId)?.Type || '';

            const editor = document.createElement('span');
            editor.style.cssText = 'display:inline-flex;gap:4px;align-items:center;';
            const sel = document.createElement('select');
            sel.style.cssText = 'padding:2px 6px;font-size:12px;border:1px solid #ccc;border-radius:4px;';
            allFileTypes.slice().sort((a,b) => (a.Type||'').localeCompare(b.Type||'')).forEach(t => {
                const o = document.createElement('option');
                o.value = String(t.id ?? t.TypeID); o.textContent = t.Type;
                if (String(t.id ?? t.TypeID) === oldTypeId) o.selected = true;
                sel.appendChild(o);
            });
            const btnS = 'padding:2px 8px;cursor:pointer;border:1px solid #ccc;border-radius:4px;background:#fff;font-size:12px;';
            const saveB = Object.assign(document.createElement('button'), { type:'button', textContent:'✓', title:'Save' });
            saveB.style.cssText = btnS + 'color:#16a34a;';
            const cancelB = Object.assign(document.createElement('button'), { type:'button', textContent:'✕', title:'Cancel' });
            cancelB.style.cssText = btnS + 'color:#dc2626;';
            editor.append(sel, saveB, cancelB);
            typeSpan.style.display = 'none'; btn.style.display = 'none';
            typeSpan.insertAdjacentElement('afterend', editor); sel.focus();

            const restore = () => { editor.remove(); typeSpan.style.display = ''; btn.style.display = ''; };
            cancelB.onclick = restore;
            saveB.onclick = async () => {
                const newTypeId = String(sel.value);
                if (newTypeId === oldTypeId) { restore(); return; }
                const newTypeObj = allFileTypes.find(t => String(t.id ?? t.TypeID) === newTypeId);
                if (!newTypeObj) { restore(); return; }
                const allNames = allFileTypes.map(t => t.Type).filter(Boolean);
                const m = oldFile.match(/^(.+?) - (.+)$/);
                const newFile = (m && allNames.some(n => n.toLowerCase() === m[1].toLowerCase()))
                    ? `${newTypeObj.Type} - ${m[2]}` : `${newTypeObj.Type} - ${oldFile}`;
                saveB.disabled = true; saveB.textContent = '…';
                try {
                    const r = await fetch('/src/server/file_handler.php?action=rename_file', {
                        method: 'POST', headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ WorksID: edId, oldFileName: oldFile, newFileName: newFile,
                            FilesID: btn.dataset.fileid || null, FileTypesID: parseInt(newTypeId, 10) })
                    });
                    const resp = await r.json();
                    const finalName = resp.FileName || newFile;
                    typeSpan.textContent = newTypeObj.Type;
                    if (link) { link.textContent = finalName; link.href = `/src/server/download.php?worksId=${edId}&file=${encodeURIComponent(finalName)}`; }
                    row.querySelectorAll('[data-filename]').forEach(el => el.dataset.filename = finalName);
                    row.querySelectorAll('[data-file]').forEach(el => el.dataset.file = finalName);
                    btn.dataset.filename = finalName; btn.dataset.typeid = newTypeId;
                    // Cache aktualisieren
                    try {
                        const fc = dataService.get('Files') || [];
                        fc.forEach(f => { if (String(f.id ?? f.FilesID) === btn.dataset.fileid) { f.FileName = finalName; f.FileTypes = parseInt(newTypeId,10); }});
                        dataService.setLocalData('Files', fc);
                    } catch {}
                    restore(); notify.success('File type updated');
                } catch { notify.error('Rename failed'); saveB.disabled = false; saveB.textContent = '✓'; }
            };
        };
    });

    // Delete file
    sub.querySelectorAll('.del-btn').forEach(btn => {
        btn.onclick = async () => {
            const { confirm: dlgConfirm } = await import('/src/core/confirmDialog.js');
            if (!await dlgConfirm({ message: `Delete "${btn.dataset.file}"?`, danger: true })) return;
            try {
                await fetch('/src/server/file_handler.php?action=delete_file', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ WorksID: edId, FileName: btn.dataset.file })
                });
                if (btn.dataset.fileid) await fetch(`/api/db-proxy.php?table=Files&id=${btn.dataset.fileid}`, { method: 'DELETE' });
                try {
                    const fc = dataService.get('Files') || [];
                    dataService.setLocalData('Files', fc.filter(f =>
                        !(String(f.id ?? f.FilesID) === btn.dataset.fileid || (String(f.WorksID) === String(edId) && f.FileName === btn.dataset.file))
                    ));
                } catch {}
                btn.closest(`.${p}-att-row`)?.remove();
                sub.querySelector('h3').textContent = `Scores (${sub.querySelectorAll(`.${p}-att-row`).length})`
                    + (opts.title ? ` — ${opts.title}` : '');
                opts.onChanged?.();
                notify.success('File deleted');
            } catch { notify.error('Delete failed'); }
        };
    });
}

// ── Phase 3: neue Edition anlegen ─────────────────────────────────────────────
// Legt einen neuen Works-Record als Edition unter masterWorkId an und öffnet
// ihn sofort im Edit-Modus, damit Hymnal/Nummer/Tune/Key direkt befüllt werden.
async function _createEdition(layout, masterWorkId, data) {
    try {
        // Master-Titel kopieren
        const master = (data.works || []).find(w =>
            String(w.id ?? w.WorksID) === String(masterWorkId)
        );
        const masterTitle = getField(master, 'Title') || '';
        const catId       = getField(master, 'CategoryID') || layout.categoryId || 4;
        const composerId  = getField(master, 'ComposerID') || null;
        const langId      = getField(master, 'LanguageID') || null;

        const r = await fetch(`${API_BASE}?table=Works`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ fields: {
                Title:        masterTitle,
                CategoryID:   catId,
                ParentWorkID: masterWorkId,
                ComposerID:   composerId,
                LanguageID:   langId,
            }})
        });
        if (!r.ok) throw new Error('Failed to create');
        const json    = await r.json();
        const newId   = json.id ?? json.data?.[0]?.id;
        if (!newId) throw new Error('No ID received');

        // Lokal in Works-Cache eintragen damit das Modal es findet
        const newRec = { id: newId, Title: masterTitle, CategoryID: catId,
                         ParentWorkID: masterWorkId, ComposerID: composerId, LanguageID: langId };
        dataService.insertLocalRecord?.('Works', newRec);
        worksData.push(newRec);

        notify.success('Edition created — please enter hymnal, number, and tune.');
        await showArchiveDetail(layout, newId, { data, editMode: true });
    } catch (e) {
        logger.error('[ModalLayoutRenderer] _createEdition failed:', e);
        notify.error('Error: ' + e.message);
    }
}

// "Liturgical Year — Assigned Sundays" wurde nach ModalBehaviors.js verschoben
// (behaviorRegistry['archive-liturgical-occasions']) und ist jetzt layout-gesteuert.
