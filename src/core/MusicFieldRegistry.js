/**
 * /src/core/MusicFieldRegistry.js
 * Central registry of all available music fields
 *
 * This registry defines ALL possible music fields that can be used in service modals.
 * ServiceTypes.MusicFields determines which subset of fields are shown for each type.
 *
 * Field properties:
 * - dbKey: the Dienste column the field writes (checked against data/schema.sql on 18.10.2026;
 *          a layout field may override it with its own dbKey, and api/sql-client.php logs any
 *          field that is no column of the table instead of saving it)
 * - label: Display label in UI
 * - category: Primary category for filtering works (organ, choir, hymntune, psalm, alleluia, liturgy, other)
 * - categories: Array of multiple categories (for special filters)
 * - defaultTag: Optional tag filter (e.g., 'funeral', 'wedding')
 */

// Sentinel-Werte für Mass-Parts ohne eigenes Werk. Werden im bigint-Werk-Feld
// gespeichert (statt einer WorksID) und überall als Text angezeigt —
// analog zum leeren "— No Dismissal —"-Eintrag.
//  -1 "spoken"  → gesprochen statt gesungen (Kyrie, Mystery of Faith, Amen)
//  -2 "omitted" → entfällt komplett (Gloria)
const SPOKEN_SENTINEL = -1;
const SPOKEN_LABEL = 'spoken';
const OMITTED_SENTINEL = -2;
const OMITTED_LABEL = 'omitted';
const NO_PRESENTATION_SENTINEL = -3;
const NO_PRESENTATION_LABEL = 'no presentation';
//  -4 "improvisation" → der Organist improvisiert (Processional/Recessional)
const IMPROVISATION_SENTINEL = -4;
const IMPROVISATION_LABEL = 'improvisation';
//  -5 "depart in silence" → kein Schlusslied; Auszug in Stille / Orgelmusik (Aschermittwoch + Fastenzeit)
const DEPART_SILENCE_SENTINEL = -5;
const DEPART_SILENCE_LABEL = 'Depart in silence / organ music';
//  -6 "Priest" → der Priester trägt den Text vor (Proclamation of the Birth of Christ an Weihnachten)
const PRIEST_SENTINEL = -6;
const PRIEST_LABEL = 'Priest';
//  -7 "silent" → in Stille (Karfreitag hat keine Gabenbereitung → Offertory entfällt/schweigt)
const SILENT_SENTINEL = -7;
const SILENT_LABEL = 'silent';
//  -8 "free text" → eigener Text statt eines Werks (z. B. Prelude „Improvisation"); der Text steht
//  in der Spalte, die das Layout-Feld als `freeTextDbKey` angibt (Prelude → PreludeText).
export const FREE_TEXT_SENTINEL = -8;
const FREE_TEXT_LABEL = 'free text';
//  -9 "instrumental" → Instrumentalmusik ohne bestimmtes Stück (Funeral-Procession, Vorgabe seit 24.10.2026).
//  Angeboten nur in Feldern mit overrides.instrumentalOption (Layout).
const INSTRUMENTAL_SENTINEL = -9;
const INSTRUMENTAL_LABEL = 'Instrumental';
// Music-Felder, die einen "— Spoken —"- bzw. "— Omitted —"-Eintrag im Dropdown anbieten.
const SPOKEN_FIELDS = new Set(['Kyrie', 'MysteryOfFaith', 'Amen', 'LaudsPsalm1', 'LaudsPsalm2', 'LaudsCanticle',
    'VesperPsalm1', 'VesperPsalm2', 'VesperCanticle', 'Passion']);
const OMITTED_FIELDS = new Set(['Gloria']);
// Felder, die einen "No presentation"-Eintrag anbieten (z. B. Presentation of the Flowers bei Weddings).
const NO_PRESENTATION_FIELDS = new Set(['PresentationFlowers']);
// Felder mit "— Improvisation —"-Eintrag (immer an erster Stelle): Ein-/Auszug + Offertory/Communion (Weddings), wo der Organist improvisiert.
const IMPROVISATION_FIELDS = new Set(['Processional', 'Recessional', 'HymnOffertory', 'HymnCommunion']);
// Konzerte (Typ 9): jedes Stück-Feld (Piece1…Piece20) kann „— Improvisation —“ sein (Orgel improvisiert, 17.12.2026).
const CONCERT_PIECE_FIELD = /^Piece\d+$/;
// Felder mit "— Priest —"-Eintrag (Proclamation of the Birth of Christ: Priester ODER Chorwerk).
const PRIEST_FIELDS = new Set(['ProclamationBirth']);

// Alle Sentinel-Werte (keine echten WorksIDs).
const SENTINEL_BY_VALUE = new Map([
    [String(SPOKEN_SENTINEL), SPOKEN_LABEL],
    [String(OMITTED_SENTINEL), OMITTED_LABEL],
    [String(NO_PRESENTATION_SENTINEL), NO_PRESENTATION_LABEL],
    [String(IMPROVISATION_SENTINEL), IMPROVISATION_LABEL],
    [String(DEPART_SILENCE_SENTINEL), DEPART_SILENCE_LABEL],
    [String(PRIEST_SENTINEL), PRIEST_LABEL],
    [String(SILENT_SENTINEL), SILENT_LABEL],
    [String(FREE_TEXT_SENTINEL), FREE_TEXT_LABEL],
    [String(INSTRUMENTAL_SENTINEL), INSTRUMENTAL_LABEL]
]);

/** True, wenn der Wert ein Sentinel ist (kein echtes Werk). */
export function isSentinelValue(v) {
    return v != null && v !== '' && SENTINEL_BY_VALUE.has(String(v));
}

/** Anzeige-Text für einen Sentinel-Wert ("spoken"/"omitted"), sonst null. */
export function sentinelLabel(v) {
    return SENTINEL_BY_VALUE.get(String(v)) || null;
}

/**
 * Dropdown-Sonderoptionen (Spoken/Omitted/…) für ein Music-Feld.
 * @param {string} registryKeyOrId
 * @param {{lent?: boolean, feast?: string}} [ctx]  Service-Kontext; lent=true → Closing Hymn bietet
 *   „No Closing Hymn — Depart in silence / organ music" an (Aschermittwoch + Fastenzeit);
 *   feast='GOOD_FRIDAY' → Offertory Hymn bietet „— Silent —" (Karfreitag hat keine Gabenbereitung).
 *   instrumental=true → „— Instrumental —" an erster Stelle (Layout-Feld mit overrides.instrumentalOption).
 *   noImprovisation=true → kein „— Improvisation —" (overrides.noImprovisation).
 *   concert=true → die Stück-Felder (PieceN) eines Konzerts bieten „— Improvisation —" an.
 *   omitted=true → „— Omitted —" auch ausserhalb von OMITTED_FIELDS (overrides.omittedOption, z. B. Kyrie der Remembrance Mass).
 */
export function getSentinelOptions(registryKeyOrId, ctx = {}) {
    const opts = [];
    if (ctx.instrumental) opts.push({ value: INSTRUMENTAL_SENTINEL, label: '— Instrumental —' });
    // Improvisation steht bewusst an erster Stelle (vor allen Werken).
    // noImprovisation (Layout-Override, z. B. Funeral): ohne diesen Eintrag
    if ((IMPROVISATION_FIELDS.has(registryKeyOrId) || (ctx.concert && CONCERT_PIECE_FIELD.test(registryKeyOrId))) && !ctx.noImprovisation) opts.push({ value: IMPROVISATION_SENTINEL, label: '— Improvisation —' });
    // Priest (Proclamation of the Birth of Christ) ebenfalls an erster Stelle vor den Chorwerken.
    if (PRIEST_FIELDS.has(registryKeyOrId)) opts.push({ value: PRIEST_SENTINEL, label: '— Priest —' });
    if (SPOKEN_FIELDS.has(registryKeyOrId))  opts.push({ value: SPOKEN_SENTINEL,  label: '— Spoken —' });
    if (OMITTED_FIELDS.has(registryKeyOrId) || ctx.omitted) opts.push({ value: OMITTED_SENTINEL, label: '— Omitted —' });
    if (NO_PRESENTATION_FIELDS.has(registryKeyOrId)) opts.push({ value: NO_PRESENTATION_SENTINEL, label: 'No presentation' });
    if (ctx.lent && registryKeyOrId === 'HymnClose') opts.push({ value: DEPART_SILENCE_SENTINEL, label: 'No Closing Hymn — Depart in silence / organ music' });
    // Karfreitag: keine Gabenbereitung → Offertory Hymn kann in Stille entfallen.
    if (ctx.feast === 'GOOD_FRIDAY' && registryKeyOrId === 'HymnOffertory') opts.push({ value: SILENT_SENTINEL, label: '— Silent —' });
    return opts;
}

export const MUSIC_FIELD_REGISTRY = {
    // ============================================================
    // HYMNS (hymntune category)
    // ============================================================
    HymnOpen: {
        dbKey: 'Opening Hymn',
        label: 'Opening Hymn',
        category: 'hymntune'
    },
    HymnOffertory: {
        dbKey: 'Offertory',
        label: 'Offertory Hymn',
        category: 'hymntune'
    },
    HymnCommunion: {
        dbKey: 'Communion',
        label: 'Communion Hymn',
        category: 'hymntune'
    },
    // OLQA: gelegentliches Chorstueck nach der Kommunion (nicht woechentlich) — Dienste.PostCommunionAnthem
    PostCommunionAnthem: {
        dbKey: 'PostCommunionAnthem',
        label: 'Choir Anthem (after Communion)',
        category: 'choir',
        categories: ['choir', 'hymntune', 'communion']
    },
    HymnClose: {
        dbKey: 'Closing',
        label: 'Closing Hymn',
        category: 'hymntune'
    },

    // ============================================================
    // LITURGICAL (psalm, alleluia categories)
    // ============================================================
    Psalm: {
        dbKey: 'PsalmNumber',
        label: 'Psalm',
        category: 'psalm'
    },
    Alleluia: {
        dbKey: 'Gospel',
        label: 'Gospel Acclamation',
        category: 'alleluia'
    },
    Sequence: {
        dbKey: 'SequenceWorkID',
        label: 'Sequence',
        category: 'liturgy'
    },
    DistributionOfAshes: {
        dbKey: 'DistributionOfAshes',
        label: 'Distribution of Ashes',
        category: 'all'
    },

    // ============================================================
    // MASS PARTS (liturgy category)
    // ============================================================
    MassSetting: {
        dbKey: 'MassSetting',
        label: 'Mass Setting',
        category: 'liturgy'
    },
    Holy: {
        dbKey: 'Holy',
        label: 'Holy',
        category: 'liturgy'
    },
    MysteryOfFaith: {
        dbKey: 'Mystery',
        label: 'Mystery of Faith',
        category: 'liturgy'
    },
    Amen: {
        dbKey: 'Amen',
        label: 'Amen',
        category: 'liturgy'
    },
    Agnus: {
        dbKey: 'Agnus',
        label: 'Lamb of God',
        category: 'liturgy'
    },

    // ============================================================
    // CHOIR (choir category) — the choir's piece of a Mass is the Choir work in Offertory (since
    // 29.09.2026); the separate „Offertory – Choir" field (Dienste.`Choir Anthem`) is gone.
    // ============================================================
    // Hymne nach dem Chorstueck (nur Weihnachten, „Hymn after Communion").
    HymnAfterCommunion: {
        dbKey: 'HymnAfterCommunion',
        label: 'Hymn after Communion',
        category: 'hymntune',
        categories: ['choir', 'hymntune']
    },

    // ============================================================
    // PROCESSIONAL MUSIC (organ, other)
    // ============================================================
    Processional: {
        dbKey: 'Processional',
        label: 'Processional',
        category: 'organ'
    },
    Recessional: {
        dbKey: 'Recessional',
        label: 'Recessional',
        category: 'organ'
    },
    Prelude: {
        dbKey: 'Prelude',
        label: 'Prelude',
        category: 'organ'
    },
    Postlude: {
        dbKey: 'Postlude',
        label: 'Postlude',
        category: 'organ'
    },

    // ============================================================
    // WEDDING SPECIFIC
    // ============================================================
    ProcessionBride: {
        dbKey: 'Procession of the Bride',
        label: 'Procession of the Bride',
        category: 'organ'
    },
    PresentationFlowers: {
        dbKey: 'Presentation of the Flowers',
        label: 'Presentation of Flowers',
        category: 'other'
    },

    // ============================================================
    // FUNERAL SPECIFIC
    // ============================================================
    SongOfFarewell: {
        dbKey: 'Song of Farewell',
        label: 'Song of Farewell',
        category: 'liturgy'
    },

    // ============================================================
    // CHOIR REHEARSAL PIECES (choir category)
    // ============================================================
    Piece1: {
        dbKey: 'ChoirPiece1',
        label: 'Piece 1',
        category: 'choir',
        categories: ['choir', 'hymntune', 'liturgy']  // Multi-category filter
    },
    Piece2: {
        dbKey: 'ChoirPiece2',
        label: 'Piece 2',
        category: 'choir',
        categories: ['choir', 'hymntune', 'liturgy']
    },
    Piece3: {
        dbKey: 'ChoirPiece3',
        label: 'Piece 3',
        category: 'choir',
        categories: ['choir', 'hymntune', 'liturgy']
    },
    Piece4: {
        dbKey: 'ChoirPiece4',
        label: 'Piece 4',
        category: 'choir',
        categories: ['choir', 'hymntune', 'liturgy']
    },
    Piece5: {
        dbKey: 'ChoirPiece5',
        label: 'Piece 5',
        category: 'choir',
        categories: ['choir', 'hymntune', 'liturgy']
    },

    // ============================================================
    // CONCERT PIECES (extended)
    // ============================================================
    Piece6: {
        dbKey: 'ChoirPiece6',
        label: 'Piece 6',
        category: 'choir',
        categories: ['choir', 'hymntune', 'liturgy', 'organ']
    },
    Piece7: {
        dbKey: 'ChoirPiece7',
        label: 'Piece 7',
        category: 'choir',
        categories: ['choir', 'hymntune', 'liturgy', 'organ']
    },
    Piece8: {
        dbKey: 'ChoirPiece8',
        label: 'Piece 8',
        category: 'choir',
        categories: ['choir', 'hymntune', 'liturgy', 'organ']
    },
    Piece9: {
        dbKey: 'ChoirPiece9',
        label: 'Piece 9',
        category: 'choir',
        categories: ['choir', 'hymntune', 'liturgy', 'organ']
    },
    Piece10: {
        dbKey: 'ChoirPiece10',
        label: 'Piece 10',
        category: 'choir',
        categories: ['choir', 'hymntune', 'liturgy', 'organ']
    },
    // Konzert: Stück 11–20 (15.12.2026), per „＋ 2 more pieces“ eingeblendet
    Piece11: {
        dbKey: 'ChoirPiece11',
        label: 'Piece 11',
        category: 'choir',
        categories: ['choir', 'hymntune', 'liturgy', 'organ']
    },
    Piece12: {
        dbKey: 'ChoirPiece12',
        label: 'Piece 12',
        category: 'choir',
        categories: ['choir', 'hymntune', 'liturgy', 'organ']
    },
    Piece13: {
        dbKey: 'ChoirPiece13',
        label: 'Piece 13',
        category: 'choir',
        categories: ['choir', 'hymntune', 'liturgy', 'organ']
    },
    Piece14: {
        dbKey: 'ChoirPiece14',
        label: 'Piece 14',
        category: 'choir',
        categories: ['choir', 'hymntune', 'liturgy', 'organ']
    },
    Piece15: {
        dbKey: 'ChoirPiece15',
        label: 'Piece 15',
        category: 'choir',
        categories: ['choir', 'hymntune', 'liturgy', 'organ']
    },
    Piece16: {
        dbKey: 'ChoirPiece16',
        label: 'Piece 16',
        category: 'choir',
        categories: ['choir', 'hymntune', 'liturgy', 'organ']
    },
    Piece17: {
        dbKey: 'ChoirPiece17',
        label: 'Piece 17',
        category: 'choir',
        categories: ['choir', 'hymntune', 'liturgy', 'organ']
    },
    Piece18: {
        dbKey: 'ChoirPiece18',
        label: 'Piece 18',
        category: 'choir',
        categories: ['choir', 'hymntune', 'liturgy', 'organ']
    },
    Piece19: {
        dbKey: 'ChoirPiece19',
        label: 'Piece 19',
        category: 'choir',
        categories: ['choir', 'hymntune', 'liturgy', 'organ']
    },
    Piece20: {
        dbKey: 'ChoirPiece20',
        label: 'Piece 20',
        category: 'choir',
        categories: ['choir', 'hymntune', 'liturgy', 'organ']
    },

    // Proben-Fenster: Abschnitt „Section Leader Rehearsal" (nur für die Section Leader, 28.11.2026)
    SLPiece1: {
        dbKey: 'SLPiece1',
        label: 'SL Piece 1',
        category: 'choir',
        categories: ['choir', 'hymntune', 'liturgy']
    },
    SLPiece2: {
        dbKey: 'SLPiece2',
        label: 'SL Piece 2',
        category: 'choir',
        categories: ['choir', 'hymntune', 'liturgy']
    },
    SLPiece3: {
        dbKey: 'SLPiece3',
        label: 'SL Piece 3',
        category: 'choir',
        categories: ['choir', 'hymntune', 'liturgy']
    },

    // ============================================================
    // SERVICE MODAL SPECIFIC (advanced fields)
    // ============================================================
    Introit: {
        dbKey: 'Introit',
        label: 'Introit',
        category: 'introit',
        categories: ['introit', 'choir', 'liturgy']  // eigene Introit-Kategorie zuerst, Chor/Liturgie weiter wählbar
    },
    // Weihnachten: ersetzt den Introit. Dropdown bietet „— Priest —" (Sentinel -6) + Chorwerke.
    ProclamationBirth: {
        dbKey: 'ProclamationOfTheBirth',
        label: 'Proclamation of the Birth',
        category: 'choir',
        categories: ['choir', 'liturgy']
    },
    Kyrie: {
        dbKey: 'Kyrie',
        label: 'Kyrie',
        category: 'liturgy'
    },
    Gloria: {
        dbKey: 'Gloria',
        label: 'Gloria',
        category: 'liturgy',
    },

    // ============================================================
    // HOLY THURSDAY — Mass of the Lord's Supper (nur am Gründonnerstag)
    // ============================================================
    // Ersetzt das Kyrie: Übergabe der Heiligen Öle (Chrisam/Krankenöl/Katechumenenöl).
    PresentationHolyOils: {
        dbKey: 'PresentationHolyOils',
        label: 'Presentation of the Holy Oils',
        category: 'liturgy',
        categories: ['choir', 'hymntune', 'liturgy']
    },
    // Fußwaschung: drei Hymnen-/Chor-Slots nach der Gospel Acclamation.
    WashingOfFeet1: {
        dbKey: 'WashingOfFeet1',
        label: 'Washing of the Feet 1',
        category: 'hymntune',
        categories: ['choir', 'hymntune']
    },
    WashingOfFeet2: {
        dbKey: 'WashingOfFeet2',
        label: 'Washing of the Feet 2',
        category: 'hymntune',
        categories: ['choir', 'hymntune']
    },
    WashingOfFeet3: {
        dbKey: 'WashingOfFeet3',
        label: 'Washing of the Feet 3',
        category: 'hymntune',
        categories: ['choir', 'hymntune']
    },
    // Fürbitten — Liturgie-Vertonung.
    UniversalPrayers: {
        dbKey: 'UniversalPrayers',
        label: 'Universal Prayers',
        category: 'liturgy'
    },
    // Übertragung des Allerheiligsten: vier Prozessions-Hymnen statt Closing/Recessional.
    ProcessionalHymn1: {
        dbKey: 'ProcessionalHymn1',
        label: 'Processional Hymn 1',
        category: 'hymntune',
        categories: ['choir', 'hymntune']
    },
    ProcessionalHymn2: {
        dbKey: 'ProcessionalHymn2',
        label: 'Processional Hymn 2',
        category: 'hymntune',
        categories: ['choir', 'hymntune']
    },
    ProcessionalHymn3: {
        dbKey: 'ProcessionalHymn3',
        label: 'Processional Hymn 3',
        category: 'hymntune',
        categories: ['choir', 'hymntune']
    },
    ProcessionalHymn4: {
        dbKey: 'ProcessionalHymn4',
        label: 'Processional Hymn 4',
        category: 'hymntune',
        categories: ['choir', 'hymntune']
    },
    // Tantum Ergo zum Abschluss der Übertragung.
    TantumErgo: {
        dbKey: 'TantumErgo',
        label: 'Tantum Ergo',
        category: 'hymntune',
        categories: ['choir', 'hymntune', 'liturgy']
    },

    // ============================================================
    // GOOD FRIDAY — Celebration of the Lord's Passion (nur am Karfreitag)
    // ============================================================
    // Passionsbericht (gesungene Passion oder Chorvertonung).
    Passion: {
        dbKey: 'Passion',
        label: 'Passion',
        category: 'liturgy',
        categories: ['choir', 'hymntune', 'liturgy']
    },
    // Enthüllung des Kreuzes — Liturgie ("Behold the wood of the Cross").
    ShowingOfTheHolyCross: {
        dbKey: 'ShowingOfTheHolyCross',
        label: 'Showing of the Holy Cross',
        category: 'liturgy'
    },
    // Kreuzverehrung: vier Hymnen-/Chor-Slots (Reproaches, Crux Fidelis, Pange Lingua …).
    AdorationOfTheHolyCross1: {
        dbKey: 'AdorationOfTheHolyCross1',
        label: 'Adoration of the Holy Cross 1',
        category: 'hymntune',
        categories: ['choir', 'hymntune', 'liturgy']
    },
    AdorationOfTheHolyCross2: {
        dbKey: 'AdorationOfTheHolyCross2',
        label: 'Adoration of the Holy Cross 2',
        category: 'hymntune',
        categories: ['choir', 'hymntune', 'liturgy']
    },
    AdorationOfTheHolyCross3: {
        dbKey: 'AdorationOfTheHolyCross3',
        label: 'Adoration of the Holy Cross 3',
        category: 'hymntune',
        categories: ['choir', 'hymntune', 'liturgy']
    },
    AdorationOfTheHolyCross4: {
        dbKey: 'AdorationOfTheHolyCross4',
        label: 'Adoration of the Holy Cross 4',
        category: 'hymntune',
        categories: ['choir', 'hymntune', 'liturgy']
    },

    // ============================================================
    // TENEBRAE — Office (eigener Service-Typ 17, tenebrae.json)
    // 3× (Psalm + Choral Anthem/Hymn) + Nunc Dimittis. Opening Hymn nutzt HymnOpen.
    // ============================================================
    TenebraePsalm1: {
        dbKey: 'TenebraePsalm1',
        label: 'Psalm 1',
        category: 'psalm'
    },
    TenebraePsalm2: {
        dbKey: 'TenebraePsalm2',
        label: 'Psalm 2',
        category: 'psalm'
    },
    TenebraePsalm3: {
        dbKey: 'TenebraePsalm3',
        label: 'Psalm 3',
        category: 'psalm'
    },
    TenebraeAnthem1: {
        dbKey: 'TenebraeAnthem1',
        label: 'Choral Anthem/Hymn 1',
        category: 'choir',
        categories: ['choir', 'hymntune']
    },
    TenebraeAnthem2: {
        dbKey: 'TenebraeAnthem2',
        label: 'Choral Anthem/Hymn 2',
        category: 'choir',
        categories: ['choir', 'hymntune']
    },
    TenebraeAnthem3: {
        dbKey: 'TenebraeAnthem3',
        label: 'Choral Anthem/Hymn 3',
        category: 'choir',
        categories: ['choir', 'hymntune']
    },

    // Lessons and Carols (typCode 45, layouts/lessons_carols.json): das Stück nach jeder Lesung — Chorwerk
    // oder Gemeindegesang. layoutOrder: PDFs, Mappen und Download All folgen dem Layout (Lesung für Lesung).
    Lesson1Music: {
        dbKey: 'Lesson1Music',
        label: 'After Lesson 1',
        category: 'choir',
        categories: ['choir', 'hymntune', 'ensemble', 'organ'],
        layoutOrder: true
    },
    Lesson2Music: {
        dbKey: 'Lesson2Music',
        label: 'After Lesson 2',
        category: 'choir',
        categories: ['choir', 'hymntune', 'ensemble', 'organ'],
        layoutOrder: true
    },
    Lesson3Music: {
        dbKey: 'Lesson3Music',
        label: 'After Lesson 3',
        category: 'choir',
        categories: ['choir', 'hymntune', 'ensemble', 'organ'],
        layoutOrder: true
    },
    Lesson4Music: {
        dbKey: 'Lesson4Music',
        label: 'After Lesson 4',
        category: 'choir',
        categories: ['choir', 'hymntune', 'ensemble', 'organ'],
        layoutOrder: true
    },
    Lesson5Music: {
        dbKey: 'Lesson5Music',
        label: 'After Lesson 5',
        category: 'choir',
        categories: ['choir', 'hymntune', 'ensemble', 'organ'],
        layoutOrder: true
    },
    Lesson6Music: {
        dbKey: 'Lesson6Music',
        label: 'After Lesson 6',
        category: 'choir',
        categories: ['choir', 'hymntune', 'ensemble', 'organ'],
        layoutOrder: true
    },
    Lesson7Music: {
        dbKey: 'Lesson7Music',
        label: 'After Lesson 7',
        category: 'choir',
        categories: ['choir', 'hymntune', 'ensemble', 'organ'],
        layoutOrder: true
    },
    Lesson8Music: {
        dbKey: 'Lesson8Music',
        label: 'After Lesson 8',
        category: 'choir',
        categories: ['choir', 'hymntune', 'ensemble', 'organ'],
        layoutOrder: true
    },
    Lesson9Music: {
        dbKey: 'Lesson9Music',
        label: 'After Lesson 9',
        category: 'choir',
        categories: ['choir', 'hymntune', 'ensemble', 'organ'],
        layoutOrder: true
    },
    VesperResponsory: {
        dbKey: 'VesperResponsory',
        label: 'The Vesper Responsory',
        category: 'choir',
        categories: ['choir', 'liturgy'],
        layoutOrder: true
    },
    // Nunc Dimittis — Canticle of Simeon zum Abschluss.
    NuncDimittis: {
        dbKey: 'NuncDimittis',
        label: 'Nunc Dimittis',
        category: 'choir',
        categories: ['choir', 'hymntune', 'liturgy']
    },

    // ============================================================
    // LAUDS — Morning Prayer (eigener Service-Typ 18, lauds.json)
    // Introduction → Opening Hymn (HymnOpen) → 1st Psalm → 2nd Psalm → Canticle.
    // ============================================================
    LaudsIntroduction: {
        dbKey: 'LaudsIntroduction',
        label: 'Introduction',
        category: 'liturgy'
    },
    LaudsPsalm1: {
        dbKey: 'LaudsPsalm1',
        label: '1st Psalm',
        category: 'psalm'
    },
    LaudsPsalm2: {
        dbKey: 'LaudsPsalm2',
        label: '2nd Psalm',
        category: 'psalm'
    },
    LaudsCanticle: {
        dbKey: 'LaudsCanticle',
        label: 'Canticle',
        category: 'choir',
        categories: ['choir', 'hymntune', 'psalm', 'liturgy']
    },

    // ============================================================
    // VESPERS — Evening Prayer (eigener Service-Typ 16, vesper.json)
    // Prelude → Hymn (HymnOpen) → 1st Psalm → 2nd Psalm → 3rd Psalm (Canticle)
    // → Magnificat → Closing Hymn (HymnClose) → Postlude.
    // Die Textstellen stehen als Text in VesperPsalm1Ref/…/VesperReading (Seitenleiste).
    // ============================================================
    VesperPsalm1: {
        dbKey: 'VesperPsalm1',
        label: '1st Psalm',
        category: 'psalm'
    },
    VesperPsalm2: {
        dbKey: 'VesperPsalm2',
        label: '2nd Psalm',
        category: 'psalm'
    },
    VesperCanticle: {
        dbKey: 'VesperCanticle',
        label: '3rd Psalm (Canticle)',
        category: 'choir',
        categories: ['choir', 'hymntune', 'psalm', 'liturgy']
    },
    Magnificat: {
        dbKey: 'Magnificat',
        label: 'Magnificat',
        category: 'choir',
        categories: ['choir', 'hymntune', 'liturgy']
    },

    // ============================================================
    // EASTER VIGIL — Osternacht (nur beim Dienst „Easter Vigil", service-gated)
    // Wortgottesdienst (3 Psalmen + Gloria + Solemn Alleluia) + Tauffeier.
    // ============================================================
    VigilPsalm1: { dbKey: 'VigilPsalm1', label: 'Psalm 1', category: 'psalm' },
    VigilPsalm2: { dbKey: 'VigilPsalm2', label: 'Psalm 2', category: 'psalm' },
    VigilPsalm3: { dbKey: 'VigilPsalm3', label: 'Psalm 3', category: 'psalm' },
    // Gloria der Osternacht — nutzt die bestehende `Gloria`-Spalte, eigener registryKey
    // (damit nur dieses Feld plan-optional ist, nicht das normale Sonntags-Gloria).
    VigilGloria: {
        dbKey: 'Gloria',
        label: 'Gloria',
        category: 'liturgy'
    },
    SolemnAlleluia: {
        dbKey: 'SolemnAlleluia',
        label: 'Solemn Alleluia',
        category: 'alleluia',
        categories: ['alleluia', 'liturgy', 'choir']
    },
    LitanyOfTheSaints: {
        dbKey: 'LitanyOfTheSaints',
        label: 'Litany of the Saints',
        category: 'liturgy'
    },
    BlessingOfWater: {
        dbKey: 'BlessingOfWater',
        label: 'Blessing of the Water',
        category: 'liturgy'
    },
    RiteOfBaptism: {
        dbKey: 'RiteOfBaptism',
        label: 'Rite of Baptism',
        category: 'liturgy',
        categories: ['liturgy', 'choir', 'hymntune']
    },
    SprinklingRite: {
        dbKey: 'SprinklingRite',
        label: 'Sprinkling Rite',
        category: 'liturgy',
        categories: ['choir', 'hymntune', 'liturgy']
    },
    VigilHymn: {
        dbKey: 'VigilHymn',
        label: 'Hymn',
        category: 'hymntune',
        categories: ['choir', 'hymntune']
    },

    // ============================================================
    // GENERAL / MULTI-PURPOSE
    // ============================================================
    Text: {
        dbKey: 'Text',
        label: 'Text',
        category: 'hymntune',
        categories: ['hymntune', 'psalm', 'alleluia', 'liturgy', 'choir', 'organ', 'other']
    }
};

/**
 * Get MUSIC_FIELDS config object from a comma-separated field list
 * @param {string} musicFieldsStr - Comma-separated field names (e.g., "HymnOpen, Psalm, Alleluia")
 * @param {Object} options - Optional overrides per field
 * @returns {Object} MUSIC_FIELDS config for ServiceModalBase
 */

