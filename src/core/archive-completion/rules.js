/**
 * /src/core/archive-completion/rules.js
 * Feld-Regeln je Kategorie: was ist Pflicht, was ist zusaetzlich editierbar, was wird gar
 * nicht erst angezeigt — und daraus: ist ein Werk vollstaendig (Works.Completed)?
 *
 * Reine Funktionen ohne globalen Zustand und ohne DOM. Die Kategorien kommen immer als
 * Parameter herein (`ctx` = { categories, parent?, children?, isCollection? } — oder direkt
 * das categories-Array). Dieselben Tabellen und dieselbe isComplete-Semantik stehen
 * gespiegelt in api/completion-rules-lib.php; beide laufen gegen dieselben Faelle
 * (scripts/tests/fixtures/completion-rules-cases.json).
 *
 * Herkunft: modules/Complete/Complete.js (bis 13.09.2026 dort fest verdrahtet).
 */

import { categoryId, categoryParentName } from '../archive-helpers.js';

// ============================================================
// REGEL-TABELLEN
// ============================================================

export const REQUIRED_DEFAULT = ['Title', 'ComposerID', 'LanguageID', 'Voicing', 'Key', 'Difficulty'];

// Kategorien mit abweichendem Pflichtfeld-Satz. Schluessel = Kategoriename, kleingeschrieben;
// Unterrubriken erben die Regel ihrer Rubrik — „Piano +" faellt unter `piano` (categoryRuleKeys).
export const REQUIRED_BY_CATEGORY = {
    // Piano: Instrumentalstueck — Sprache/Stimmen entfallen ganz (siehe HIDDEN_BY_CATEGORY),
    // Tonart und Schwierigkeit stehen zur Verfuegung, sind aber keine Pflicht.
    piano: ['Title', 'ComposerID'],
    // Orgel: eine Tonart-Angabe gibt es beim Gros des Bestandes nicht. Choralvorspiele,
    // Hymnus-Bearbeitungen und Charakterstuecke stehen in der Tonart ihrer Melodie und
    // tragen traditionell keine Tonartbezeichnung — gesetzt ist sie bei 19 von 14.866
    // Werken der Rubrik. Als Pflichtfeld haette sie jede Orgelkarte blockiert.
    // Sichtbar und ausfuellbar bleibt sie, nur eben freiwillig.
    organ: ['Title', 'ComposerID'],
    // Organ + und Organ (4 Hands & Feet) behalten den vollen Satz: dort IST die Tonart
    // gepflegt (39 von 40 bzw. 17 von 30 Werken). Ohne diese beiden Eintraege wuerden sie
    // die Regel der Rubrik `organ` erben (siehe categoryRuleKeys) und die Angabe verlieren.
    // Organ + / Piano +: die Besetzung (Instruments) ist Pflicht (Nutzerwunsch 27.09.2026)
    'organ +': ['Title', 'ComposerID', 'Key', 'Difficulty', 'Instruments'],
    'piano +': ['Title', 'ComposerID', 'Instruments'],
    'organ (4 hands & feet)': ['Title', 'ComposerID', 'Key', 'Difficulty'],
    // Liturgy (Alleluia Verse) (seit 26.09.2026; davor „Alleluia Refrain", bis 13.09.2026 „Liturgy (Alleluia)", die Gospel Acclamation):
    // jeder Ruf braucht zusaetzlich den zugehoerigen Refrain aus der Unterrubrik
    // „Liturgy (Alleluia Refrain)" (Gemeinderuf, bis 26.09.2026 „Alleluia Response"). Schluessel ist der VOLLE Kategoriename, damit die Regel
    // nicht fuer die ganze Rubrik liturgy gilt (siehe categoryRuleKeys).
    'liturgy (alleluia verse)': ['Title', 'ComposerID', 'LanguageID', 'Voicing', 'Key', 'Difficulty', 'AlleluiaRefrain'],
    // Ab 13.09.2026 (Entscheidung Nutzer): schlankere Pflicht, weil der volle Standardsatz dort
    // kaum gepflegt ist. Sprache/Stimmen/Tonart/Schwierigkeit bleiben freiwillig (OPTIONAL_BY_CATEGORY).
    // HymnTune: Titel und Komponist. Tune ist seit 08.10.2026 freiwillig — nicht jede Melodie hat
    // einen Tune-Namen, „none" ist erlaubt (Nutzer).
    hymntune: ['Title', 'ComposerID'],
    // Liturgy allgemein (Music, Mass Settings, Sequence, Text, Other, Alleluia Refrain …):
    // Titel + Komponist. Speziellere Liturgy-Regeln stehen darunter (exakter Name schlaegt Rubrik).
    liturgy: ['Title', 'ComposerID'],
    'liturgy (responsorial psalm)': ['Title', 'ComposerID', 'LanguageID', 'Voicing'],
    // Gregorianik: Titel, Komponist, Sprache (Latin wird automatisch gesetzt)
    'liturgy (gregorian chant)': ['Title', 'ComposerID', 'LanguageID'],
    'liturgy (alleluia (gregorian))': ['Title', 'ComposerID', 'LanguageID'],
    'liturgy (communion)': ['Title', 'ComposerID', 'LanguageID'],
    'liturgy (gradual)': ['Title', 'ComposerID', 'LanguageID'],
    'liturgy (introit)': ['Title', 'ComposerID', 'LanguageID'],
    'liturgy (offertory)': ['Title', 'ComposerID', 'LanguageID'],
    orchestra: ['Title', 'ComposerID'],
    other: ['Title', 'ComposerID'],
    text: ['Title', 'ComposerID'],
};

// Felder, die eine Kategorie gar nicht erst anzeigt. Neben echten Werk-Feldern duerfen hier
// auch die Karten-Bausteine 'OneAndDone' und 'ChoirAnthem' stehen. Versteckte Felder werden
// automatisch aus requiredFields()/optionalFields() entfernt — sonst waere eine Karte nie
// vollstaendig, weil ein unsichtbares Pflichtfeld nicht ausfuellbar ist.
const GREGORIAN_HIDDEN = ['Voicing', 'Key', 'Difficulty', 'Duration', 'RehearsalsNeeded'];
export const HIDDEN_BY_CATEGORY = {
    piano: ['LanguageID', 'Voicing', 'RehearsalsNeeded', 'OneAndDone', 'ChoirAnthem'],
    // Orgel: Instrumentalstueck ohne Text und ohne Chorstimmen — Sprache und Voicing
    // entfallen. Probenbedarf ebenso: der Organist uebt allein, das ist keine Groesse
    // fuer die Chorprobenplanung. Gilt fuer die ganze Rubrik, also auch fuer
    // „Organ (Literature)", „Organ (Improvisation)" und „Organ (Hymn Tune Playing)".
    // „Organ +" und „Organ (4 Hands & Feet)" behalten ihre eigenen Regeln (exakter
    // Name schlaegt Rubrik, siehe categoryRuleKeys) — dort wird sehr wohl geprobt.
    // Difficulty ebenfalls: die Schwierigkeit eines Orgelstuecks haengt an Registrierung
    // und Instrument, eine Dreier-Skala sagt darueber nichts Brauchbares.
    organ: ['LanguageID', 'Voicing', 'RehearsalsNeeded', 'Difficulty'],
    // Gregorianik: einstimmige Choraele ohne Taktordnung. Stimmen, Tonart und Schwierigkeit
    // gibt es nicht, Dauer und Probenbedarf sind bei einem Choral keine Planungsgroesse.
    // Uebrig bleiben als Pflicht Titel, Komponist und Sprache (siehe requiredFields:
    // versteckte Felder fallen automatisch aus dem Pflichtsatz).
    'liturgy (gregorian chant)': GREGORIAN_HIDDEN,
    // Die Proprien liegen seit 13.09.2026 unter Liturgy — gleiche Regel wie der Band
    'liturgy (alleluia (gregorian))': GREGORIAN_HIDDEN,
    'liturgy (communion)': GREGORIAN_HIDDEN,
    'liturgy (gradual)': GREGORIAN_HIDDEN,
    'liturgy (introit)': GREGORIAN_HIDDEN,
    'liturgy (offertory)': GREGORIAN_HIDDEN,
    // Organ +: Orgel plus Instrumente. Sprache gibt es nicht, und Voicing meint Chorstimmen —
    // die Besetzung steht stattdessen im eigenen Feld 'Instruments' (OPTIONAL_BY_CATEGORY).
    // Schluessel ist der VOLLE Kategoriename, damit „Organ" selbst unberuehrt bleibt.
    'organ +': ['LanguageID', 'Voicing'],
    // Organ (4 Hands & Feet): Orgelduo, also ebenfalls keine Sprache und keine Chorstimmen.
    // Anders als bei „Organ +" kein Instruments-Feld — die Besetzung steckt im Rubriknamen.
    'organ (4 hands & feet)': ['LanguageID', 'Voicing'],
    // Organ (Hymn Tune Playing): Hymnen-Begleitsaetze, Intonationen, Descants. Kennung ist die
    // Melodie (Tune); eine Dauer wird nicht gepflegt (0 von 298 Werken, Stand 11.09.2026).
    // Exakter Name ersetzt die Rubrik-Regel → deren Liste hier vollstaendig wiederholen.
    'organ (hymn tune playing)': ['LanguageID', 'Voicing', 'RehearsalsNeeded', 'Difficulty', 'Duration'],
    // HymnTune (08.10.2026, Nutzer): Gemeindelied — keine Chorstimmen, Schwierigkeit, Dauer, Probenbedarf.
    // Stattdessen Gesangbuch + Nummer (work-form.js zeigt HymnalsID/Hymnal Number nur hier).
    hymntune: ['Voicing', 'Difficulty', 'Duration', 'RehearsalsNeeded'],
};

// Felder, die im ganzen Sammelband gleich sind: steht der Wert am Haupteintrag, belegt die
// Stueckliste leere Zellen damit vor — und ein Stueck gilt beim Feld als gefuellt, wenn es
// der Band ist (missingRequired mit ctx.parent). Difficulty gehoert bewusst NICHT dazu — die
// unterscheidet sich von Stueck zu Stueck und darf nicht vom Band geerbt werden.
export const INHERIT_FROM_PARENT = ['LanguageID', 'Voicing'];

// Sprache, die eine Kategorie automatisch bekommt, wenn keine gesetzt ist (Name aus der Tabelle
// Language). Gregorianik ist immer Latein — Spiegel: CR_DEFAULT_LANGUAGE_BY_CATEGORY (PHP).
const DEFAULT_LANGUAGE_BY_CATEGORY = {
    'liturgy (gregorian chant)': 'Latin',
    'liturgy (alleluia (gregorian))': 'Latin',
    'liturgy (communion)': 'Latin',
    'liturgy (gradual)': 'Latin',
    'liturgy (introit)': 'Latin',
    'liturgy (offertory)': 'Latin',
};

// Felder, die fuer den GANZEN Band gelten: Sie stehen im Stueck-Dialog einmal oben, werden
// am Band gespeichert und in jedes Stueck geschrieben — keine eigene Spalte je Stueck.
// Organ +/Piano +: die Besetzung (z. B. „Trumpet") ist fuer alle Stuecke eines Heftes gleich.
export const ALBUM_WIDE_BY_CATEGORY = {
    'organ +': ['Instruments'],
    'piano +': ['Instruments'],
};

// Felder, die in der Sammelband-Stueckliste zusaetzlich bearbeitbar sind, ohne Pflicht zu sein.
// (Auf der Karte stehen sie ohnehin — die Tabelle soll denselben Satz anbieten.)
export const OPTIONAL_DEFAULT = ['Duration', 'RehearsalsNeeded'];
export const OPTIONAL_BY_CATEGORY = {
    // Organ +: statt Voicing das Klartext-Feld „welche Instrumente" — freiwillig, nicht Pflicht.
    // Tune steht hier ausdruecklich mit drin: ohne den Eintrag wuerde „Organ +" als einzige
    // Orgel-Rubrik ohne Melodie-Feld dastehen, weil eine eigene Regel die der Rubrik
    // vollstaendig ersetzt (siehe ruleFor). „Organ (4 Hands & Feet)" erbt sie ohnehin.
    'organ +': ['Duration', 'RehearsalsNeeded', 'Instruments', 'TunesID'],
    // Orgel: die zugrunde liegende Choralmelodie. Fuer Choralvorspiele, Hymnus-Bearbeitungen
    // und die ganze Rubrik „Hymn Tune Playing" ist das die eigentliche Kennung des Stuecks —
    // der Titel nennt oft nur „Praeludium". Freiwillig, nicht Pflicht: freie Stuecke
    // (Toccaten, Sonaten) liegen keiner Melodie zugrunde.
    // RehearsalsNeeded steht hier nur der Vollstaendigkeit halber und faellt durch
    // HIDDEN_BY_CATEGORY automatisch wieder heraus (siehe optionalFields).
    organ: ['Duration', 'RehearsalsNeeded', 'TunesID'],
    // Piano +: Klavier plus Instrumente — dieselbe Klartext-Besetzung wie bei „Organ +".
    // Eigener Eintrag, weil die Rubrik „piano" sonst gar kein Instruments-Feld kennt
    // (exakter Name schlaegt Rubrik, siehe ruleFor). Pflicht/Hidden bleiben die von „piano".
    'piano +': ['Duration', 'Instruments'],
    // Freiwillige Felder der schlankeren Regeln (13.09.2026) — sichtbar, aber nicht rot.
    hymntune: ['LanguageID', 'Key', 'TunesID'],
    liturgy: ['LanguageID', 'Voicing', 'Key', 'Difficulty', 'Duration', 'RehearsalsNeeded'],
    orchestra: ['LanguageID', 'Voicing', 'Key', 'Difficulty', 'Duration', 'RehearsalsNeeded', 'Instruments'],
    other: ['LanguageID', 'Voicing', 'Key', 'Difficulty', 'Duration', 'RehearsalsNeeded'],
    text: ['LanguageID', 'Voicing', 'Key', 'Difficulty', 'Duration', 'RehearsalsNeeded'],
    // Choral-Baende: seit 21.09.2026 Unterrubrik von Liturgy — ohne diesen Eintrag erbten sie die
    // freiwilligen Liturgie-Felder (exakter Name schlaegt Rubrik, siehe ruleFor). Bewusst leer.
    'liturgy (gregorian chant)': [],
};

// Auf der KARTE eines Sammelbands zaehlen nur Angaben des Bandes selbst. Tonart,
// Schwierigkeit & Co. gehoeren zu den Stuecken und werden im Stueck-Dialog gepflegt —
// am Band blieben sie sonst dauerhaft rot. (Die Spalten des Dialogs richten sich weiter
// nach requiredFields() der Kategorie.)
export const ALBUM_CARD_REQUIRED = ['Title', 'ComposerID'];

/** Felder, deren Wert als Ganzzahl gespeichert wird (Eingabe-Normalisierung). */
export const INT_FIELDS = ['ComposerID', 'LanguageID', 'RehearsalsNeeded', 'AlleluiaRefrain', 'TunesID'];

/** Alle Tabellen auf einen Blick — der PHP-Test vergleicht sie mit dem Spiegel. */
export const RULE_TABLES = {
    REQUIRED_DEFAULT, REQUIRED_BY_CATEGORY, HIDDEN_BY_CATEGORY, INHERIT_FROM_PARENT,
    ALBUM_WIDE_BY_CATEGORY, OPTIONAL_DEFAULT, OPTIONAL_BY_CATEGORY, ALBUM_CARD_REQUIRED, INT_FIELDS,
};

// ============================================================
// HELFER
// ============================================================

/** ctx darf das categories-Array selbst sein oder ein Objekt { categories, … }. */
function catsOf(ctx) {
    if (Array.isArray(ctx)) return ctx;
    return (ctx && Array.isArray(ctx.categories)) ? ctx.categories : [];
}

/**
 * Schluessel fuer die Feld-Regeln, von speziell nach allgemein: erst der EXAKTE
 * Kategoriename, dann der Name der Rubrik (klein geschrieben).
 *
 * Dadurch erbt „Piano +" weiterhin die Regeln von „piano", waehrend
 * „Liturgy (Alleluia Verse)" eine eigene Regel bekommen kann, ohne dass sie fuer die ganze
 * Rubrik „liturgy" gilt — sonst haetten auch Music und Mass Settings das Refrain-Feld.
 * Unbekannte Kategorie → ['—'] (greift in keiner Tabelle, also Standard-Regeln).
 */
export function categoryRuleKeys(work, ctx) {
    const id = work && work.CategoryID;
    const cat = catsOf(ctx).find(c => String(categoryId(c)) === String(id));
    if (!cat) return ['—'];
    const exact = (cat.Category || '').trim().toLowerCase();
    const parent = (categoryParentName(cat) || '').trim().toLowerCase();
    return exact === parent ? [exact] : [exact, parent];
}

/** Erster Treffer in einer Regel-Tabelle — spezifisch schlaegt allgemein. */
function ruleFor(work, table, ctx) {
    for (const k of categoryRuleKeys(work, ctx)) {
        if (Array.isArray(table[k])) return table[k];
    }
    return null;
}

/** Vorgabe-Sprache der Kategorie (z. B. 'Latin') oder null — siehe DEFAULT_LANGUAGE_BY_CATEGORY. */
export function defaultLanguageName(work, ctx) {
    for (const k of categoryRuleKeys(work, ctx)) {
        if (DEFAULT_LANGUAGE_BY_CATEGORY[k]) return DEFAULT_LANGUAGE_BY_CATEGORY[k];
    }
    return null;
}

/** Felder, die diese Kategorie gar nicht anzeigt — siehe HIDDEN_BY_CATEGORY. */
export function hiddenFields(work, ctx) {
    return ruleFor(work, HIDDEN_BY_CATEGORY, ctx) || [];
}

/** Blendet die Kategorie dieses Feld aus? Gilt auch fuer 'OneAndDone' und 'ChoirAnthem'. */
export function isHidden(work, field, ctx) {
    return hiddenFields(work, ctx).includes(field);
}

/** Pflichtfelder dieses Werks — je nach Kategorie (siehe REQUIRED_BY_CATEGORY). */
export function requiredFields(work, ctx) {
    const req = ruleFor(work, REQUIRED_BY_CATEGORY, ctx);
    const hid = hiddenFields(work, ctx);
    return (req || REQUIRED_DEFAULT).filter(f => !hid.includes(f));
}

/** Zusaetzlich bearbeitbare, aber nicht verpflichtende Felder — siehe OPTIONAL_BY_CATEGORY. */
export function optionalFields(work, ctx) {
    const opt = ruleFor(work, OPTIONAL_BY_CATEGORY, ctx);
    const hid = hiddenFields(work, ctx);
    return (opt || OPTIONAL_DEFAULT).filter(f => !hid.includes(f));
}

/**
 * Zeigt die Karte dieses Feld? Anders als die fest verdrahteten Felder erscheint
 * „AlleluiaRefrain" nur dort, wo die Kategorie-Regel es nennt — sonst stuende es bei
 * jedem Choral und jeder Orgelsonate.
 */
export function showsField(work, key, ctx) {
    return requiredFields(work, ctx).includes(key) || optionalFields(work, ctx).includes(key);
}

/** Band-weite Felder dieser Kategorie — siehe ALBUM_WIDE_BY_CATEGORY. */
export function albumWideFields(work, ctx) {
    return (ruleFor(work, ALBUM_WIDE_BY_CATEGORY, ctx) || []).filter(f => !isHidden(work, f, ctx));
}

/** Ist das Feld gefuellt? Leer = null/undefined/'' — Duration 0 und AlleluiaRefrain 0 ebenso. */
export function fieldFilled(work, field) {
    const v = work ? work[field] : undefined;
    if (v === null || v === undefined) return false;
    const s = String(v).trim();
    if (s === '') return false;
    if (field === 'Duration' && Number(v) === 0) return false;
    // 0 ist keine Werk-ID, sondern „nichts zugewiesen".
    if (field === 'AlleluiaRefrain' && Number(v) === 0) return false;
    return true;
}

/**
 * Sammelband-Haupteintrag? Kein Stueck (ParentWorkID leer) UND entweder als Sammelband
 * gekennzeichnet (IsCollection = 1), vom Aufrufer als solcher gemeldet (ctx.isCollection)
 * oder mit Stuecken (ctx.children nicht leer).
 */
export function isAlbum(work, ctx) {
    if (!work || work.ParentWorkID) return false;
    if (Number(work.IsCollection) === 1) return true;
    if (ctx && !Array.isArray(ctx)) {
        if (ctx.isCollection === true) return true;
        if (Array.isArray(ctx.children) && ctx.children.length > 0) return true;
    }
    return false;
}

/** Pflichtfelder auf der Karte: beim Sammelband nur ALBUM_CARD_REQUIRED, sonst alle. */
export function cardRequiredFields(work, ctx) {
    const req = requiredFields(work, ctx);
    return isAlbum(work, ctx) ? req.filter(f => ALBUM_CARD_REQUIRED.includes(f)) : req;
}

/**
 * Fehlende Pflichtfelder (in Regel-Reihenfolge).
 *   - Sammelband (isAlbum): nur seine Karten-Pflichtfelder (ALBUM_CARD_REQUIRED).
 *   - Stueck mit ctx.parent: alle Pflichtfelder; INHERIT_FROM_PARENT-Felder zaehlen als
 *     gefuellt, wenn der Band sie hat.
 *   - sonst: alle Pflichtfelder der Kategorie.
 */
export function missingRequired(work, ctx) {
    if (!work) return [];
    const album = isAlbum(work, ctx);
    const fields = album ? cardRequiredFields(work, ctx) : requiredFields(work, ctx);
    const parent = !album && ctx && !Array.isArray(ctx) ? (ctx.parent || null) : null;
    return fields.filter(f => {
        if (fieldFilled(work, f)) return false;
        if (parent && INHERIT_FROM_PARENT.includes(f) && fieldFilled(parent, f)) return false;
        return true;
    });
}

/** Vollstaendig = keine fehlenden Pflichtfelder (siehe missingRequired). */
export function isComplete(work, ctx) {
    return missingRequired(work, ctx).length === 0;
}

/** Wert fuer Works.Completed: 1 oder 0. */
export function completedFlag(work, ctx) {
    return isComplete(work, ctx) ? 1 : 0;
}
