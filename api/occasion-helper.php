<?php
/**
 * api/occasion-helper.php — Ableitung des kanonischen liturgischen Anlass-Schluessels.
 *
 * Ein occasion_key ist lesejahr-unabhaengig und joinbar:
 *   'ORDINARY/02'          = 2. Sonntag im Jahreskreis
 *   'ADVENT/01'            = 1. Adventssonntag
 *   'EASTER/02'            = 2. Sonntag der Osterzeit
 *   'FEAST/CORPUS_CHRISTI' = benanntes Fest
 *
 * Quelle hier: Ordnernamen aus church/Ademar/ wie "2 OT A", "10 OT A".
 *   OT = Ordinary Time (Jahreskreis), Zahl = Sonntagsnummer, A/B/C = Lesejahr.
 *
 * Das JS-Pendant (/src/core/occasion-key.js) leitet denselben Schluessel aus einem
 * Datum ab (fuer die Chorvorschlaege im Service-Modal, Phase 2).
 */

/**
 * Parst einen Ademar-Ordnernamen.
 *
 * @return array|null  ['occasion_key'=>'ORDINARY/02', 'cycle'=>'A', 'season'=>'ORDINARY', 'week'=>2, 'label'=>'2. Sonntag im Jahreskreis']
 *                      oder null wenn nicht erkannt.
 */
function parseAdemarFolder(string $folder): ?array {
    $name = trim($folder);

    // Jahreskreis: "<Woche> OT <Lesejahr>"  z.B. "2 OT A", "10 OT A", "6 OT A"
    if (preg_match('/\b(\d{1,2})\s+OT\s+([ABC])\b/i', $name, $m)) {
        return ademarOccasion('ORDINARY', (int)$m[1], strtoupper($m[2]));
    }

    // Starke Zeiten: Saison-Keyword + "<Woche><Lesejahr>" irgendwo im Namen.
    //   "1 - ADVENT 1A", "3 EASTER 2A", "4 - 4LENT 4A", "5 - LENT 5A"
    // Die fuehrende Zahl ist nur eine Sortier-Nr; Woche+Lesejahr stehen NACH
    // dem Keyword (z.B. "... LENT 5A" -> Woche 5, Lesejahr A).
    foreach (['ADVENT', 'LENT', 'EASTER'] as $season) {
        $pos = stripos($name, $season);
        if ($pos === false) continue;
        $after = substr($name, $pos + strlen($season));
        if (preg_match('/(\d{1,2})\s*([ABC])\b/i', $after, $m)) {
            return ademarOccasion($season, (int)$m[1], strtoupper($m[2]));
        }
    }

    // Benannte Feste/Tage: "1 - ASH WEDNESDAY", "11 PENTECOST ABC", "ALL SAINTS",
    // "MARY, MOTHER OF GOD" … Diese gelten in der Regel fuer ALLE Lesejahre (cycle=null).
    $core = preg_replace('/^\s*\d+\s*[-–—]?\s*/u', '', $name);   // fuehrende Sortier-Nr weg
    $core = preg_replace('/\s+(ABC|A|B|C)\s*$/i', '', $core);    // Lesejahr-Suffix weg (gilt fuer alle)
    $norm = strtolower(trim(preg_replace('/\s+/', ' ', preg_replace('/[^a-z0-9\s]/i', ' ', $core))));
    $map = ademarFeastMap();
    if ($norm !== '' && isset($map[$norm])) {
        [$keySuffix, $feast, $label] = $map[$norm];
        return [
            'occasion_key' => 'FEAST/' . $keySuffix,
            'cycle'        => null,        // benannte Feste: gilt fuer alle Lesejahre A/B/C
            'season'       => 'FEAST',
            'week'         => null,
            'label'        => $label,
            'feast'        => $feast,      // LiturgicalCalendar.Feast-Text fuer Lesungen
        ];
    }

    return null;
}

/**
 * Mappt normalisierte Ademar-Ordnerkerne (ohne Sortier-Nr / Lesejahr-Suffix) auf
 * benannte Feste. Wert: [Key-Suffix, LiturgicalCalendar.Feast-Text, Anzeige-Label].
 */
function ademarFeastMap(): array {
    return [
        'ash wednesday'                => ['ASH_WEDNESDAY', 'Ash Wednesday', 'Ash Wednesday'],
        'christmas vigil'              => ['CHRISTMAS_VIGIL', 'The Nativity (Vigil)', 'Christmas (Vigil)'],
        'christmas day'                => ['CHRISTMAS', 'The Nativity (Christmas)', 'Christmas Day'],
        'christmas'                    => ['CHRISTMAS', 'The Nativity (Christmas)', 'Christmas Day'],
        'easter sunday'                => ['EASTER_SUNDAY', 'Easter Sunday', 'Easter Sunday'],
        'holy family'                  => ['HOLY_FAMILY', 'Holy Family', 'Holy Family'],
        'mary mother of god'           => ['MARY_MOTHER_OF_GOD', 'Solemnity of Mary, Mother of God', 'Mary, Mother of God'],
        'epiphany'                     => ['EPIPHANY', 'Epiphany', 'Epiphany'],
        'palm sunday'                  => ['PALM_SUNDAY', 'Palm Sunday', 'Palm Sunday'],
        'holy thursday'                => ['HOLY_THURSDAY', 'Holy Thursday', 'Holy Thursday'],
        'ascension of the lord'        => ['ASCENSION', 'Ascension of the Lord', 'Ascension of the Lord'],
        'ascension'                    => ['ASCENSION', 'Ascension of the Lord', 'Ascension of the Lord'],
        'good friday'                  => ['GOOD_FRIDAY', 'Good Friday', 'Good Friday'],
        'all saints'                   => ['ALL_SAINTS', 'All Saints', 'All Saints'],
        'holy cross'                   => ['HOLY_CROSS', 'Exaltation of the Holy Cross', 'Exaltation of the Holy Cross'],
        'immaculate conception'        => ['IMMACULATE_CONCEPTION', 'The Immaculate Conception of the Blessed Virgin Mary', 'Immaculate Conception'],
        'thanksgiving'                 => ['THANKSGIVING', 'Thanksgiving Day', 'Thanksgiving'],
        'the annunciation'             => ['ANNUNCIATION', 'Annunciation of the Lord', 'Annunciation'],
        'annunciation'                 => ['ANNUNCIATION', 'Annunciation of the Lord', 'Annunciation'],
        'the presentation of the lord' => ['PRESENTATION', 'Presentation of the Lord', 'Presentation of the Lord'],
        'presentation of the lord'     => ['PRESENTATION', 'Presentation of the Lord', 'Presentation of the Lord'],
        'the transfiguration'          => ['TRANSFIGURATION', 'Transfiguration of the Lord', 'Transfiguration'],
        'transfiguration'              => ['TRANSFIGURATION', 'Transfiguration of the Lord', 'Transfiguration'],
        'trinity sunday'               => ['TRINITY', 'Trinity Sunday', 'Trinity Sunday'],
        'pentecost'                    => ['PENTECOST', 'Pentecost Sunday', 'Pentecost'],
    ];
}

/** Baut das occasion-Array inkl. zur LiturgicalCalendar.Feast passendem Label. */
function ademarOccasion(string $season, int $week, string $cycle): array {
    $ord = ordinalSuffixEn($week);
    $labels = [
        'ORDINARY' => "$week$ord Sunday in Ordinary Time",
        'ADVENT'   => "$week$ord Sunday of Advent",
        'LENT'     => "$week$ord Sunday of Lent",
        'EASTER'   => "$week$ord Sunday of Easter",
    ];
    return [
        'occasion_key' => $season . '/' . str_pad((string)$week, 2, '0', STR_PAD_LEFT),
        'cycle'        => $cycle,
        'season'       => $season,
        'week'         => $week,
        'label'        => $labels[$season] ?? ($season . ' ' . $week),
    ];
}

/**
 * Mappt einen occasion_key auf den passenden Feast-Text in der LiturgicalCalendar-Tabelle,
 * damit die Lesungen (L1_A, Psalm_A, Gospel_A ...) fuer die KI-Begruendung geladen werden koennen.
 *
 * @return string|null  LIKE-Muster fuer LiturgicalCalendar.Feast, oder null.
 */
function occasionToFeastLike(string $occasionKey): ?string {
    if (preg_match('#^(ORDINARY|ADVENT|LENT|EASTER)/(\d{2})$#', $occasionKey, $m)) {
        $season = $m[1];
        $week   = (int)$m[2];
        $ord    = ordinalSuffixEn($week);
        // LiturgicalCalendar.Feast: "2nd Sunday in Ordinary Time", "3rd Sunday of Advent" etc.
        if ($season === 'ORDINARY') return "$week$ord Sunday in Ordinary Time";
        $name = ['ADVENT' => 'Advent', 'LENT' => 'Lent', 'EASTER' => 'Easter'][$season];
        return "$week$ord Sunday of $name";
    }
    // Benannte Feste: FEAST/<SUFFIX> → LiturgicalCalendar.Feast-Text aus der Registry.
    if (preg_match('#^FEAST/(.+)$#', $occasionKey, $m)) {
        $reg = feastRegistry();
        if (isset($reg[$m[1]])) return $reg[$m[1]]['feast'];   // ggf. null (kein Kalender-Eintrag)
    }
    return null;
}

/**
 * Kanonische Registry aller benannten Feste/Soli (FEAST/<SUFFIX>).
 *   'label' = Anzeige-Label,  'feast' = LiturgicalCalendar.Feast-Text (oder null = keine Lesungen).
 * Single source für Ademar-Ordner, CRCCM-Mapping, Labels und Lesungs-Lookup.
 */
function feastRegistry(): array {
    return [
        'ASH_WEDNESDAY'        => ['label' => 'Ash Wednesday',                 'feast' => 'Ash Wednesday'],
        'CHRISTMAS_VIGIL'      => ['label' => 'Christmas (Vigil)',             'feast' => 'The Nativity (Vigil)'],
        'CHRISTMAS'            => ['label' => 'Christmas Day',                  'feast' => 'The Nativity (Christmas)'],
        'EASTER_SUNDAY'        => ['label' => 'Easter Sunday',                 'feast' => 'Easter Sunday'],
        'EASTER_VIGIL'         => ['label' => 'Easter Vigil',                  'feast' => null],
        'HOLY_FAMILY'          => ['label' => 'Holy Family',                   'feast' => 'Holy Family'],
        'MARY_MOTHER_OF_GOD'   => ['label' => 'Mary, Mother of God',           'feast' => 'Solemnity of Mary, Mother of God'],
        'EPIPHANY'             => ['label' => 'Epiphany',                      'feast' => 'Epiphany'],
        'PALM_SUNDAY'          => ['label' => 'Palm Sunday',                   'feast' => 'Palm Sunday'],
        'HOLY_THURSDAY'        => ['label' => 'Holy Thursday',                 'feast' => 'Holy Thursday'],
        'ASCENSION'            => ['label' => 'Ascension of the Lord',         'feast' => 'Ascension of the Lord'],
        'GOOD_FRIDAY'          => ['label' => 'Good Friday',                   'feast' => 'Good Friday'],
        'ALL_SAINTS'           => ['label' => 'All Saints',                    'feast' => 'All Saints'],
        'HOLY_CROSS'           => ['label' => 'Exaltation of the Holy Cross',  'feast' => 'Exaltation of the Holy Cross'],
        'IMMACULATE_CONCEPTION'=> ['label' => 'Immaculate Conception',         'feast' => 'The Immaculate Conception of the Blessed Virgin Mary'],
        'THANKSGIVING'         => ['label' => 'Thanksgiving',                  'feast' => 'Thanksgiving Day'],
        'ANNUNCIATION'         => ['label' => 'Annunciation',                  'feast' => 'Annunciation of the Lord'],
        'PRESENTATION'         => ['label' => 'Presentation of the Lord',      'feast' => 'Presentation of the Lord'],
        'TRANSFIGURATION'      => ['label' => 'Transfiguration',               'feast' => 'Transfiguration of the Lord'],
        'TRINITY'              => ['label' => 'Trinity Sunday',                'feast' => 'Trinity Sunday'],
        'PENTECOST'            => ['label' => 'Pentecost',                     'feast' => 'Pentecost Sunday'],
        'BAPTISM'              => ['label' => 'Baptism of the Lord',           'feast' => 'Baptism of the Lord'],
        'CHRIST_THE_KING'      => ['label' => 'Christ the King',               'feast' => 'Christ the King'],
        'CORPUS_CHRISTI'       => ['label' => 'Corpus Christi',                'feast' => null],
        'SACRED_HEART'         => ['label' => 'Sacred Heart of Jesus',         'feast' => null],
        'ALL_SOULS'            => ['label' => "All Souls' Day",                'feast' => "All Souls' Day"],
        'ASSUMPTION'           => ['label' => 'Assumption of the BVM',         'feast' => 'Assumption'],
        'GUADALUPE'            => ['label' => 'Our Lady of Guadalupe',         'feast' => 'Our Lady of Guadalupe'],
        'PETER_AND_PAUL'       => ['label' => 'Sts Peter and Paul',            'feast' => 'Saints Peter and Paul, Apostles'],
        'LATERAN'              => ['label' => 'Dedication of the Lateran Basilica', 'feast' => 'The Dedication of the Lateran Basilica'],
        'HOLY_NAME'            => ['label' => 'Holy Name of Jesus',            'feast' => 'The Most Holy Name of Jesus'],
        'CHAIR_OF_PETER'       => ['label' => 'Chair of St Peter',             'feast' => 'Chair of Saint Peter'],
        'JOHN_BAPTIST'         => ['label' => 'Nativity of St John the Baptist','feast' => 'Nativity of Saint John the Baptist'],
        'JOSEPH'               => ['label' => 'St Joseph',                     'feast' => 'Saint Joseph, Spouse of the BVM'],
        'JOSEPH_WORKER'        => ['label' => 'St Joseph the Worker',          'feast' => 'Saint Joseph the Worker'],
        'CHRISM_MASS'          => ['label' => 'Chrism Mass',                   'feast' => null],

        // Kuratierte benannte Feste — Suffix = bereits erzeugter Roh-Slug (Keys bleiben stabil),
        // 'feast' = exakter LiturgicalCalendar-Text → Reverse-Match. Nur Label wird kuratiert.
        // Weihnachtsoktav / Herrenfeste
        'THE_NATIVITY_DURING_NIGHT'   => ['label' => 'Christmas (Night)',                'feast' => 'The Nativity (During Night)'],
        'HOLY_INNOCENTS'              => ['label' => 'Holy Innocents',                   'feast' => 'Holy Innocents'],
        'HOLY_GUARDIAN_ANGELS'        => ['label' => 'Holy Guardian Angels',            'feast' => 'Holy Guardian Angels'],
        // Marienfeste
        'NATIVITY_OF_THE_BVM'         => ['label' => 'Nativity of the BVM',             'feast' => 'Nativity of the BVM'],
        'PRESENTATION_OF_THE_BVM'     => ['label' => 'Presentation of the BVM',         'feast' => 'Presentation of the BVM'],
        'QUEENSHIP_OF_THE_BVM'        => ['label' => 'Queenship of the BVM',            'feast' => 'Queenship of the BVM'],
        'VISITATION_OF_THE_BVM'       => ['label' => 'Visitation of the BVM',           'feast' => 'Visitation of the BVM'],
        'OUR_LADY_OF_SORROWS'         => ['label' => 'Our Lady of Sorrows',             'feast' => 'Our Lady of Sorrows'],
        'OUR_LADY_OF_LOURDES'         => ['label' => 'Our Lady of Lourdes',             'feast' => 'Our Lady of Lourdes'],
        'OUR_LADY_OF_FATIMA'          => ['label' => 'Our Lady of Fatima',             'feast' => 'Our Lady of Fatima'],
        'OUR_LADY_OF_MOUNT_CARMEL'    => ['label' => 'Our Lady of Mount Carmel',        'feast' => 'Our Lady of Mount Carmel'],
        'OUR_LADY_OF_THE_ROSARY'      => ['label' => 'Our Lady of the Rosary',          'feast' => 'Our Lady of the Rosary'],
        // Apostel & Evangelisten (Feste)
        'SAINT_ANDREW_APOSTLE'              => ['label' => 'St Andrew, Apostle',                  'feast' => 'Saint Andrew, Apostle'],
        'SAINT_THOMAS_APOSTLE'             => ['label' => 'St Thomas, Apostle',                  'feast' => 'Saint Thomas, Apostle'],
        'SAINT_JAMES_APOSTLE'              => ['label' => 'St James, Apostle',                   'feast' => 'Saint James, Apostle'],
        'SAINT_BARTHOLOMEW_APOSTLE'        => ['label' => 'St Bartholomew, Apostle',            'feast' => 'Saint Bartholomew, Apostle'],
        'SAINT_MATTHIAS_APOSTLE'           => ['label' => 'St Matthias, Apostle',               'feast' => 'Saint Matthias, Apostle'],
        'SAINT_BARNABAS_APOSTLE'           => ['label' => 'St Barnabas, Apostle',               'feast' => 'Saint Barnabas, Apostle'],
        'SAINT_MATTHEW_APOSTLE_AND_EVANGELIST' => ['label' => 'St Matthew, Apostle & Evangelist', 'feast' => 'Saint Matthew, Apostle and Evangelist'],
        'SAINT_JOHN_APOSTLE_AND_EVANGELIST'    => ['label' => 'St John, Apostle & Evangelist',    'feast' => 'Saint John, Apostle and Evangelist'],
        'SAINT_MARK_EVANGELIST'            => ['label' => 'St Mark, Evangelist',                 'feast' => 'Saint Mark, Evangelist'],
        'SAINT_LUKE_EVANGELIST'            => ['label' => 'St Luke, Evangelist',                 'feast' => 'Saint Luke, Evangelist'],
        'SAINTS_PHILIP_AND_JAMES_APOSTLES' => ['label' => 'Sts Philip & James, Apostles',       'feast' => 'Saints Philip and James, Apostles'],
        'SAINTS_SIMON_AND_JUDE_APOSTLES'   => ['label' => 'Sts Simon & Jude, Apostles',         'feast' => 'Saints Simon and Jude, Apostles'],
        'SAINT_STEPHEN_FIRST_MARTYR'       => ['label' => 'St Stephen, First Martyr',           'feast' => 'Saint Stephen, First Martyr'],
        'SAINTS_MICHAEL_GABRIEL_AND_RAPHAEL_ARCHANGELS' => ['label' => 'Sts Michael, Gabriel & Raphael, Archangels', 'feast' => 'Saints Michael, Gabriel, and Raphael, Archangels'],
        'CONVERSION_OF_SAINT_PAUL'         => ['label' => 'Conversion of St Paul',              'feast' => 'Conversion of Saint Paul'],
    ];
}

/** Ordinalwort ("First", "Twenty-Sixth", "Thirtieth") → Zahl, oder null. */
function ordinalWordToNum(string $w): ?int {
    $w = strtolower(trim($w));
    static $units = [
        'first'=>1,'second'=>2,'third'=>3,'fourth'=>4,'fifth'=>5,'sixth'=>6,'seventh'=>7,'eighth'=>8,
        'ninth'=>9,'tenth'=>10,'eleventh'=>11,'twelfth'=>12,'thirteenth'=>13,'fourteenth'=>14,'fifteenth'=>15,
        'sixteenth'=>16,'seventeenth'=>17,'eighteenth'=>18,'nineteenth'=>19,'twentieth'=>20,'thirtieth'=>30,
    ];
    static $tens = ['twenty'=>20,'thirty'=>30];
    static $unit1 = ['first'=>1,'second'=>2,'third'=>3,'fourth'=>4,'fifth'=>5,'sixth'=>6,'seventh'=>7,'eighth'=>8,'ninth'=>9];
    if (isset($units[$w])) return $units[$w];
    if (preg_match('/^(twenty|thirty)[\s-]+(\w+)$/', $w, $m) && isset($tens[$m[1]], $unit1[$m[2]])) {
        return $tens[$m[1]] + $unit1[$m[2]];
    }
    return null;
}

/** Normalisiert einen Feast-/Label-Text für robustes Matching (lowercase, nur alnum + Space). */
function occasionNormalize(string $s): string {
    return trim(preg_replace('/\s+/', ' ', strtolower(preg_replace('/[^a-z0-9\s]/i', ' ', $s))));
}

/**
 * Alternative Schreibweisen desselben Festes → kanonischer FEAST-Suffix. Wichtig, weil der
 * Feast-Text je nach Quelle/Jahr variiert (z.B. „Most Holy Body & Blood" vs „Most Holy Body
 * and Blood of Christ") und sonst zwei verschiedene Notizen entstünden. Keys werden vor dem
 * Vergleich normalisiert.
 */
function feastAliases(): array {
    return [
        'most holy body and blood of christ'         => 'CORPUS_CHRISTI',
        'the most holy body and blood of christ'     => 'CORPUS_CHRISTI',
        'most holy body blood'                       => 'CORPUS_CHRISTI',  // aus „Most Holy Body & Blood"
        'most holy body and blood'                   => 'CORPUS_CHRISTI',
        'body and blood of christ'                   => 'CORPUS_CHRISTI',
        'corpus christi'                             => 'CORPUS_CHRISTI',
        'most sacred heart of jesus'                 => 'SACRED_HEART',
        'the most sacred heart of jesus'             => 'SACRED_HEART',
        'sacred heart of jesus'                      => 'SACRED_HEART',
        'our lord jesus christ king of the universe' => 'CHRIST_THE_KING',
        'our lord jesus christ the king of the universe' => 'CHRIST_THE_KING',
        'solemnity of our lord jesus christ king of the universe' => 'CHRIST_THE_KING',
        'christ the king'                            => 'CHRIST_THE_KING',
        'the most holy trinity'                      => 'TRINITY',
        'most holy trinity'                          => 'TRINITY',
        'trinity sunday'                             => 'TRINITY',
        'solemnity of mary'                          => 'MARY_MOTHER_OF_GOD',
        'mary the holy mother of god'                => 'MARY_MOTHER_OF_GOD',
        'all saints'                                 => 'ALL_SAINTS',
        'all saints day'                             => 'ALL_SAINTS',
        'holy family'                               => 'HOLY_FAMILY',
        'holy family of jesus'                       => 'HOLY_FAMILY',
        'the holy family of jesus mary and joseph'   => 'HOLY_FAMILY',
        'annunciation of the lord'                   => 'ANNUNCIATION',
        'the annunciation of the lord'               => 'ANNUNCIATION',
        'the nativity of the lord christmas'         => 'CHRISTMAS',
        'the nativity of the lord'                   => 'CHRISTMAS',
        'nativity of the lord'                       => 'CHRISTMAS',
        'easter vigil'                               => 'EASTER_VIGIL',
        'easter night vigil'                         => 'EASTER_VIGIL',
        'the easter vigil'                           => 'EASTER_VIGIL',
        'christmas eve'                              => 'CHRISTMAS_VIGIL',
        'christmas midnight'                         => 'THE_NATIVITY_DURING_NIGHT',
        'epiphany of the lord'                       => 'EPIPHANY',
        'the epiphany of the lord'                   => 'EPIPHANY',
        'ascension'                                  => 'ASCENSION',
        'the ascension of the lord'                  => 'ASCENSION',
        'assumption of the blessed virgin mary'      => 'ASSUMPTION',
        'the assumption of the blessed virgin mary'  => 'ASSUMPTION',
        'solemnity of mary the holy mother of god'   => 'MARY_MOTHER_OF_GOD',
        'memorial of our lady of sorrows'            => 'OUR_LADY_OF_SORROWS',
        'kreuzerhöhung'                              => 'HOLY_CROSS',
        'exaltation of the holy cross'               => 'HOLY_CROSS',
        // Gründonnerstag: die kuratierten Werke liegen alle unter FEAST/HOLY_THURSDAY,
        // der Dienst heißt aber oft „Mass of the Lord's Supper" / „Maundy Thursday".
        // occasionNormalize macht aus „Lord's" → „lord s" (Apostroph→Space), daher beide Formen.
        'mass of the lords supper'                   => 'HOLY_THURSDAY',
        'mass of the lord s supper'                  => 'HOLY_THURSDAY',
        'evening mass of the lords supper'           => 'HOLY_THURSDAY',
        'evening mass of the lord s supper'          => 'HOLY_THURSDAY',
        'thursday of the lords supper'               => 'HOLY_THURSDAY',
        'thursday of the lord s supper'              => 'HOLY_THURSDAY',
        'thursday of the lords supper evening mass'  => 'HOLY_THURSDAY',
        'thursday of the lord s supper evening mass' => 'HOLY_THURSDAY',
        'maundy thursday'                            => 'HOLY_THURSDAY',
        'holy maundy thursday'                       => 'HOLY_THURSDAY',
        // Karfreitag: kuratierte Werke liegen unter FEAST/GOOD_FRIDAY, der Dienst heißt
        // aber oft „Good Friday Liturgy" / „Celebration of the Lord's Passion".
        'good friday liturgy'                        => 'GOOD_FRIDAY',
        'celebration of the lords passion'           => 'GOOD_FRIDAY',
        'celebration of the lord s passion'          => 'GOOD_FRIDAY',
        'the celebration of the lords passion'       => 'GOOD_FRIDAY',
        'the celebration of the lord s passion'      => 'GOOD_FRIDAY',
        'friday of the passion of the lord'          => 'GOOD_FRIDAY',
        'good friday of the lords passion'           => 'GOOD_FRIDAY',
        'good friday of the lord s passion'          => 'GOOD_FRIDAY',
    ];
}

/** Reverse-Map: normalisierter Feast-/Label-Text → FEAST-Suffix (Registry + Aliase). */
function reverseFeastSuffix(string $norm): ?string {
    static $rev = null;
    if ($rev === null) {
        $rev = [];
        foreach (feastRegistry() as $suffix => $meta) {
            if (!empty($meta['feast'])) $rev[occasionNormalize((string)$meta['feast'])] = $suffix;
            if (!empty($meta['label'])) $rev[occasionNormalize((string)$meta['label'])] = $suffix;
        }
        foreach (feastAliases() as $variant => $suffix) {
            $rev[occasionNormalize($variant)] = $suffix;
        }
    }
    return $rev[$norm] ?? null;
}

/**
 * Leitet aus dem Feast-Text (+ optional Datum) eines Dienstes den festtags-/lesejahr-
 * UNABHÄNGIGEN occasion_key ab. Reihenfolge:
 *   1) Nummerierte Sonntage  → ORDINARY/02, ADVENT/01, LENT/05, EASTER/02 (vereint A/B/C)
 *   2) Benanntes Fest        → FEAST/<kanonischer Suffix> aus der Registry
 *   3) Fallback              → FEAST/<roher Slug aus dem Feast-Text> (kehrt jährlich wieder,
 *                              da der Feast-Text Jahr für Jahr identisch ist)
 * Kein Feast-Text → [null, ''] (Anlass nicht bestimmbar → Aufrufer nutzt datums-Fallback).
 *
 * @return array{0:?string,1:string}  [occasion_key|null, label]
 */
function resolveOccasionKey(string $feast, string $date = ''): array {
    $feast = trim($feast);
    $key = feastToOccasion($feast);
    if ($key) return [$key, occasionKeyLabel($key)];
    if ($feast === '') return [null, ''];

    $norm = occasionNormalize($feast);
    if ($norm === '') return [null, ''];

    $suffix = reverseFeastSuffix($norm);
    if ($suffix) return ['FEAST/' . $suffix, occasionKeyLabel('FEAST/' . $suffix)];

    $raw = strtoupper(preg_replace('/\s+/', '_', $norm));
    return ['FEAST/' . $raw, $feast];
}

/**
 * Anlass aus einem WERK-TITEL lesen — bei Proprien (Introitus, Communio, Psalm, Alleluia,
 * Offertorium, Gradual, Sequenz) steht der Sonntag fast immer im Titel oder Untertitel:
 *   „Communion - 5th Sunday of Easter", „OT 23 - I Am the Light", „Advent - 3A Lord Lord come",
 *   „Third Sunday of Lent / B", „Twenty-Second Sunday in Ordinary Time / C", „Entrance - Epiphany".
 *
 * @return array|null [occasion_key, cycle|null] — cycle nur, wenn der Titel ihn nennt.
 */
function occasionFromTitle(string $title): ?array {
    $t = trim($title);
    if ($t === '') return null;
    // Vorspann der Proprien abschneiden („Communion — …", „Introit for …", „Entrance I - …")
    $t = preg_replace('/^\s*(communion|introit|entrance|offertory|gradual|sequence|alleluia|psalm|responsorial psalm|antiphon|chant)\b[\s.:IVX\d]*(for|-|–|—|:)?\s*/i', '', $t);
    $t = str_replace(['–', '—'], '-', $t);

    // Lesejahr: „/ B", „- B -", „(C)", „3A"
    $cycle = null;
    // Nur ein allein stehender Buchstabe vor Trenner/Ende: „Lent 4 A - …", „/ B", „(C)" — aber nicht
    // „Advent 4 - Behold, A Virgin …" (dort folgt ein Wort, kein Trenner).
    if (preg_match('/(?:^|[\s\/(\-])([ABC])(?=\s*(?:$|[\/)\-.,]))/', $t, $m)) $cycle = $m[1];
    // „Year B", „Cycle C", „3A"/„28A" (Sonntagsnummer + Lesejahr)
    elseif (preg_match('/\b(?:year|cycle)\s+([ABC])\b/i', $t, $m)) $cycle = strtoupper($m[1]);
    elseif (preg_match('/\b\d{1,2}([ABC])\b/', $t, $m)) $cycle = $m[1];

    $norm = strtolower($t);
    $seasons = ['advent' => 'ADVENT', 'lent' => 'LENT', 'easter' => 'EASTER', 'ordinary time' => 'ORDINARY', 'ot' => 'ORDINARY'];

    // „3rd Sunday of Advent", „Third Sunday in Ordinary Time", „22nd Sunday"
    if (preg_match('/\b(\d{1,2})(?:st|nd|rd|th)?\s+sunday\s+(?:of|in|after)?\s*(advent|lent|easter|ordinary time)?/i', $t, $m)) {
        $n = (int)$m[1];
        $season = $seasons[strtolower($m[2] ?? '')] ?? null;
        if ($season && $n >= 1 && $n <= 34) return [$season . '/' . str_pad((string)$n, 2, '0', STR_PAD_LEFT), $cycle];
    }
    if (preg_match('/\b([a-z\-]+)\s+sunday\s+(?:of|in|after)\s+(advent|lent|easter|ordinary time)/i', $t, $m)) {
        $n = ordinalWordToNum($m[1]);
        $season = $seasons[strtolower($m[2])] ?? null;
        if ($n && $season) return [$season . '/' . str_pad((string)$n, 2, '0', STR_PAD_LEFT), $cycle];
    }
    // Kurzformen der Pfarrei: „OT 23", „OT 26 - B", „Advent - 3A", „Lent 4", „Easter 5C"
    if (preg_match('/\b(ot|ordinary time|advent|lent|easter)\b[\s\-:]*([0-9]{1,2})\s*([ABC])?\b/i', $t, $m)) {
        $season = $seasons[strtolower($m[1])] ?? null;
        $n = (int)$m[2];
        if ($season && $n >= 1 && $n <= 34) return [$season . '/' . str_pad((string)$n, 2, '0', STR_PAD_LEFT), !empty($m[3]) ? strtoupper($m[3]) : $cycle];
    }
    // „32nd Sunday - …" ohne Zeitangabe ist in der Pfarrei immer der Jahreskreis
    if (preg_match('/\b(\d{1,2})(?:st|nd|rd|th)\s+sunday\b/i', $t, $m)) {
        $n = (int)$m[1];
        if ($n >= 1 && $n <= 34) return ['ORDINARY/' . str_pad((string)$n, 2, '0', STR_PAD_LEFT), $cycle];
    }
    // Weihnachten mit Messzeit
    if (preg_match('/christmas|nativity of the lord/i', $norm)) {
        if (preg_match('/midnight|during the night|at night/i', $norm)) return ['FEAST/THE_NATIVITY_DURING_NIGHT', $cycle];
        if (preg_match('/vigil|eve/i', $norm)) return ['FEAST/CHRISTMAS_VIGIL', $cycle];
        if (preg_match('/dawn|day|mass during the day/i', $norm)) return ['FEAST/CHRISTMAS', $cycle];
    }
    // Ganze Zeiten („Communion Antiphons for Ordinary Time", „Easter Season 9")
    if (preg_match('/\b(advent|lent|easter|christmas|ordinary time)\b\s*(season)?/i', $t, $m)
        && preg_match('/\b(antiphons?|season|propers?|series|collection)\b/i', $t)) {
        $season = $seasons[strtolower($m[1])] ?? (strtolower($m[1]) === 'christmas' ? 'CHRISTMAS' : null);
        if ($season) return ['SEASON/' . $season, null];
    }
    // Römische Zählung („Introit for Lent III")
    if (preg_match('/\b(advent|lent|easter|ordinary time)\b[\s\-:]*\b(I{1,3}|IV|V|VI{0,3}|IX|X)\b/i', $t, $m)) {
        static $rom = ['I' => 1, 'II' => 2, 'III' => 3, 'IV' => 4, 'V' => 5, 'VI' => 6, 'VII' => 7, 'VIII' => 8, 'IX' => 9, 'X' => 10];
        $season = $seasons[strtolower($m[1])] ?? null;
        $n = $rom[strtoupper($m[2])] ?? null;
        if ($season && $n) return [$season . '/' . str_pad((string)$n, 2, '0', STR_PAD_LEFT), $cycle];
    }
    // Feste, die unter anderem Namen auf den Blaettern stehen
    static $aliases = [
        '/\bassumption\b/i'                                    => 'ASSUMPTION',
        '/\bbody and blood\b|\bcorpus christi\b/i'             => 'CORPUS_CHRISTI',
        '/\bchrist,?\s+the\s+king\b|\bking of the universe\b/i' => 'CHRIST_THE_KING',
        '/\bpalm sunday\b|\bpassion\b/i'                       => 'PALM_SUNDAY',
        '/\bjohn the baptist\b/i'                              => 'JOHN_BAPTIST',
        '/\bgood friday\b|\bgd\.?\s*fri\b/i'                 => 'GOOD_FRIDAY',
        '/\beaster vigil\b/i'                                  => 'EASTER_VIGIL',
        '/\bholy thursday\b|\blord\'s supper\b/i'             => 'HOLY_THURSDAY',
    ];
    foreach ($aliases as $re => $feast) {
        if (preg_match($re, $t) && isset(feastRegistry()[$feast])) return ['FEAST/' . $feast, $cycle];
    }
    // Feste: über die vorhandene Auflösung (Pentecost, Epiphany, Christ the King, Ash Wednesday …)
    $clean = trim(preg_replace('/\s*[\/(]?\s*[ABC]\s*[)]?\s*$/', '', $t));   // „… / A", „… (B)", „Baptism of the Lord A"
    $clean = preg_replace('/^\s*[A-Z][a-z]+ \d{1,2}\s*:\s*/', '', $clean);        // „September 14: Triumph of the Cross"
    $clean = trim(preg_replace('/\s*-\s*[A-Z][a-z]+.*$/', '', $clean)) ?: $clean;   // „Pentecost - They Were All Filled"
    [$key] = resolveOccasionKey($clean);
    if ($key && str_starts_with($key, 'FEAST/') && isset(feastRegistry()[substr($key, 6)])) return [$key, $cycle];
    return null;
}

/**
 * Reverse: Feast-Text ("17th Sunday in Ordinary Time") → occasion_key ('ORDINARY/17').
 * @return string|null
 */
function feastToOccasion(string $feast): ?string {
    if (preg_match('/(\d{1,2})\s*(?:st|nd|rd|th)?\s+Sunday\s+in\s+Ordinary\s+Time/i', $feast, $m)) {
        return 'ORDINARY/' . str_pad($m[1], 2, '0', STR_PAD_LEFT);
    }
    if (preg_match('/(\d{1,2})\s*(?:st|nd|rd|th)?\s+Sunday\s+of\s+(Advent|Lent|Easter)/i', $feast, $m)) {
        return strtoupper($m[2]) . '/' . str_pad($m[1], 2, '0', STR_PAD_LEFT);
    }
    return null;
}

/** Roh-Slug („SAINT_BENEDICT", „NATIVITY_OF_THE_BVM") → lesbares Title-Case-Label. */
function slugToLabel(string $suffix): string {
    static $minor = ['of','the','and','in','on','after','before','for','de','to','a','an'];
    static $acro = ['bvm'=>'BVM','usa'=>'USA','ot'=>'OT','i'=>'I','ii'=>'II','iii'=>'III','iv'=>'IV',
                    'v'=>'V','vi'=>'VI','vii'=>'VII','viii'=>'VIII','ix'=>'IX','x'=>'X','xi'=>'XI','xii'=>'XII','xxiii'=>'XXIII'];
    $words = array_values(array_filter(explode(' ', strtolower(str_replace('_', ' ', $suffix))), fn($w) => $w !== ''));
    $out = [];
    foreach ($words as $i => $w) {
        if (isset($acro[$w]))               $out[] = $acro[$w];
        elseif ($i > 0 && in_array($w, $minor, true)) $out[] = $w;
        else                                $out[] = ucfirst($w);
    }
    return implode(' ', $out);
}

/** Menschenlesbares Label fuer einen occasion_key (+ optional Lesejahr). */
function occasionKeyLabel(string $occasionKey, ?string $cycle = null): string {
    if (preg_match('#^LITYEAR/(.+)$#', $occasionKey, $m)) {
        $base = ['WEDDING' => 'Wedding', 'FUNERAL' => 'Funeral', 'SCHOOL' => 'School Service'][$m[1]] ?? slugToLabel($m[1]);
    } elseif (preg_match('#^FEAST/(.+)$#', $occasionKey, $m)) {
        $reg = feastRegistry();
        $base = $reg[$m[1]]['label'] ?? slugToLabel($m[1]);
    } elseif (preg_match('#^SEASON/(.+)$#', $occasionKey, $m)) {
        $base = ['ADVENT'=>'Advent (whole season)','LENT'=>'Lent (whole season)',
                 'EASTER'=>'Easter (whole season)','ORDINARY'=>'Ordinary Time (general)'][$m[1]] ?? $m[1];
    } else {
        $base = occasionToFeastLike($occasionKey) ?: $occasionKey;
    }
    return ($cycle !== null && $cycle !== '') ? "$base ($cycle)" : $base;
}

function ordinalSuffixEn(int $n): string {
    if ($n % 100 >= 11 && $n % 100 <= 13) return 'th';
    switch ($n % 10) {
        case 1: return 'st';
        case 2: return 'nd';
        case 3: return 'rd';
        default: return 'th';
    }
}

/**
 * Liest die Lesungen eines Anlasses fuer ein Lesejahr aus LiturgicalCalendar.
 * @return array  ['L1'=>..,'L2'=>..,'Psalm'=>..,'Gospel'=>..] (leere Strings wenn nicht gefunden)
 */
function readingsForOccasion(PDO $pdo, string $occasionKey, string $cycle): array {
    $empty = ['L1' => '', 'L2' => '', 'Psalm' => '', 'Gospel' => ''];
    $feastLike = occasionToFeastLike($occasionKey);
    if (!$feastLike) return $empty;

    $c = in_array($cycle, ['A', 'B', 'C'], true) ? $cycle : 'A';
    try {
        $stmt = $pdo->prepare(
            "SELECT `L1_$c` AS L1, `L2_$c` AS L2, `Psalm_$c` AS Psalm, `Gospel_$c` AS Gospel
             FROM LiturgicalCalendar WHERE Feast = ? LIMIT 1"
        );
        $stmt->execute([$feastLike]);
        $row = $stmt->fetch(PDO::FETCH_ASSOC);
        if (!$row) return $empty;
        return [
            'L1'     => (string)($row['L1'] ?? ''),
            'L2'     => (string)($row['L2'] ?? ''),
            'Psalm'  => (string)($row['Psalm'] ?? ''),
            'Gospel' => (string)($row['Gospel'] ?? ''),
        ];
    } catch (\Throwable $e) {
        return $empty;
    }
}

/**
 * Kanonischer Katalog ALLER zuweisbaren liturgischen Anlässe.
 * Single source für (a) den KI-Prompt (erlaubte Keys) und (b) die Validierung
 * beim Speichern. Reihenfolge = Kirchenjahr (Advent → Christ König).
 *
 * @return array  Liste von ['key'=>'ORDINARY/02','label'=>'2nd Sunday in Ordinary Time',
 *                            'group'=>'Ordinary Time','cyclic'=>true]
 *                'cyclic' = Anlass hängt vom Lesejahr A/B/C ab (Sonntage),
 *                false bei benannten Festen/Saisons (gelten für alle Lesejahre).
 */
function occasionCatalog(): array {
    $out = [];

    // Saisons (ganze Zeit, lesejahr-übergreifend)
    $seasons = [
        'SEASON/ADVENT'    => 'Advent (whole season)',
        'SEASON/CHRISTMAS' => 'Christmas (whole season)',
        'SEASON/LENT'      => 'Lent (whole season)',
        'SEASON/EASTER'    => 'Easter (whole season)',
        'SEASON/ORDINARY'  => 'Ordinary Time (general)',
    ];
    foreach ($seasons as $k => $label) {
        $out[] = ['key' => $k, 'label' => $label, 'group' => 'Seasons', 'cyclic' => false];
    }

    // Nummerierte Sonntage (lesejahr-abhängig A/B/C)
    $numbered = [
        ['ADVENT',   4,  'Advent',        'Sunday of Advent'],
        ['LENT',     5,  'Lent',          'Sunday of Lent'],
        ['EASTER',   7,  'Easter',        'Sunday of Easter'],
        ['ORDINARY', 34, 'Ordinary Time', 'Sunday in Ordinary Time'],
    ];
    foreach ($numbered as [$season, $max, $group, $suffix]) {
        for ($w = 1; $w <= $max; $w++) {
            $ord = ordinalSuffixEn($w);
            $out[] = [
                'key'    => $season . '/' . str_pad((string)$w, 2, '0', STR_PAD_LEFT),
                'label'  => "$w$ord $suffix",
                'group'  => $group,
                'cyclic' => true,
            ];
        }
    }

    // Benannte Feste / Solemnitäten (gelten für alle Lesejahre)
    foreach (feastRegistry() as $suffix => $meta) {
        $out[] = [
            'key'    => 'FEAST/' . $suffix,
            'label'  => $meta['label'],
            'group'  => 'Feasts & Solemnities',
            'cyclic' => false,
        ];
    }

    // Kasualien (Wedding/Funeral) — anlassbasiert, nicht datums-/lesejahrgebunden.
    // Ersetzen das frühere LiturgicalYear-Flag-System.
    foreach (['WEDDING' => 'Wedding', 'FUNERAL' => 'Funeral', 'SCHOOL' => 'School Service'] as $sfx => $lbl) {
        $out[] = ['key' => 'LITYEAR/' . $sfx, 'label' => $lbl, 'group' => 'Rituals', 'cyclic' => false];
    }

    return $out;
}

/** Set aller gültigen occasion_keys (für schnelle Validierung). */
function validOccasionKeys(): array {
    static $set = null;
    if ($set === null) {
        $set = [];
        foreach (occasionCatalog() as $o) $set[$o['key']] = true;
    }
    return $set;
}

/** Prüft, ob ein occasion_key im kanonischen Katalog existiert. */
function isValidOccasionKey(string $key): bool {
    return isset(validOccasionKeys()[$key]);
}
