/**
 * Symbol fuer das Besetzungs-Badge einer Messe (Dienste.Badge): Instrument nach Stichwort.
 * „Brass" → 🎺, „Strings" → 🎻, „Handbells" → 🔔 … sonst 🎵.
 */
const ICONS = [
    [/brass|trumpet|trombone|horn|tuba|fanfare/i, '🎺'],
    [/string|violin|viola|cello|bass(?!oon)|quartet/i, '🎻'],
    [/sax/i, '🎷'],
    [/flute|recorder|oboe|clarinet|bassoon|wind/i, '🪈'],
    [/bell/i, '🔔'],
    [/piano|keyboard/i, '🎹'],
    [/guitar/i, '🎸'],
    [/drum|percussion|timpani/i, '🥁'],
    [/harp/i, '🪕'],
];

function badgeIcon(text) {
    const t = String(text || '');
    for (const [re, icon] of ICONS) if (re.test(t)) return icon;
    return '🎵';
}

/** „🎺 Brass" */
export function badgeLabel(text) {
    return text ? `${badgeIcon(text)} ${text}` : '';
}
