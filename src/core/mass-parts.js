/**
 * /src/core/mass-parts.js — feste Satz-Rollen der Messvertonungen (OLQA, 26.09.2026).
 * Jedes Stueck unter einer Mass Setting traegt Works.MassPart (einer der Werte unten). Damit sind
 * die Service-Felder (Kyrie, Gloria, Holy …) unabhaengig vom Titel verknuepft — auch bei deutschen
 * oder lateinischen Titeln. guessMassPart() schlaegt die Rolle aus dem Titel vor (Import, Backfill).
 */
export const MASS_PARTS = [
    'Kyrie', 'Glory to God', 'Gospel Acclamation', 'Lenten Gospel Acclamation', 'General Intercessions',
    'Holy', 'Memorial Acclamation A', 'Memorial Acclamation B', 'Memorial Acclamation C', 'Amen', 'Lamb of God',
];

// Service-Feld (MusicFieldRegistry-Schluessel) → erlaubte Rollen
export const PARTS_FOR_FIELD = {
    Kyrie: ['Kyrie'],
    Gloria: ['Glory to God'], VigilGloria: ['Glory to God'],
    Holy: ['Holy'],
    MysteryOfFaith: ['Memorial Acclamation A', 'Memorial Acclamation B', 'Memorial Acclamation C'],
    Amen: ['Amen'],
    Agnus: ['Lamb of God'],
};

// Reihenfolge zaehlt: Spezifisches zuerst (Lenten vor Gospel, Memorial vor Holy, Doxology vor Amen)
const PATTERNS = [
    ['Lamb of God', /lamb of god|agnus dei|lamm gottes/i],
    ['Lenten Gospel Acclamation', /lenten|lent\b|praise to you,? lord jesus|glory (and praise )?to you,? (o |lord )?(word of god|jesus christ)/i],
    ['Gospel Acclamation', /gospel acclamation|alleluia|halleluja/i],
    ['General Intercessions', /intercession|prayer of the faithful|f(ü|u)rbitte|kyrie.*litany/i],
    ['Memorial Acclamation A', /memorial acclamation a\b|we proclaim your death/i],
    ['Memorial Acclamation B', /memorial acclamation b\b|when we eat this bread/i],
    ['Memorial Acclamation C', /memorial acclamation c\b|save us,? savio(u)?r/i],
    ['Amen', /doxology|great amen|\bamen\b/i],
    ['Glory to God', /gloria|glory to god|ehre sei gott/i],
    ['Kyrie', /kyrie|k(ý|y)rie|lord,? have mercy|penitential act|herr,? erbarme/i],
    ['Holy', /sanctus|holy,? holy|^holy\b|heilig/i],
];

export function guessMassPart(title) {
    const t = String(title || '');
    for (const [part, re] of PATTERNS) if (re.test(t)) return part;
    return null;
}
