/**
 * /src/core/choir-pdf-settings.js
 * Was in die erzeugte CHOIR-Mappe kommt — je Chor/Ensemble einstellbar (Choir → Edit group).
 * Cantor- und Organisten-Mappen enthalten immer alles.
 *
 * Gespeichert in AppConfig als pdf_choir_<ChoirID>_<switch> ('1'/'0'). Fehlt ein Wert, gilt der
 * fruehere pfarreiweite Schalter pdf_include_<switch> (Settings → General bis 29.09.2026), sonst „an".
 * Der Schalter des Chorstuecks heisst seit 18.10.2026 choir_piece (vorher choir_anthem, nach dem
 * entfernten Feld „Choir Anthem"; Migration 194 hat die Werte umkopiert).
 */

import { configService } from '/src/core/config-service.js';

/** [Schalter, Beschriftung, Hinweis] */
export const CHOIR_PDF_SWITCHES = [
    ['acclamations', 'Acclamations', 'Kyrie, Gloria, Holy, Mystery of Faith, Amen, Lamb of God'],
    ['choir_piece', 'Choir piece', 'The piece the choir sings (Offertory)'],
    ['children_dismissal', "Children's dismissal", "Music for the Children's Liturgy dismissal"],
    ['ocia_dismissal', 'OCIA dismissal', 'Music for the OCIA dismissal'],
];

const keyOf = (choirId, sw) => `pdf_choir_${choirId}_${sw}`;
const raw = (key) => {
    const e = configService.getAll().find(c => c.key === key);
    return e ? String(e.value ?? '') : null;
};

/** Ein Schalter eines Chors (true = wird gedruckt). */
export function choirPdfSwitch(choirId, sw) {
    const v = choirId ? raw(keyOf(choirId, sw)) : null;
    if (v !== null && v !== '') return v === '1' || v === 'true';
    return configService.getBoolean(`pdf_include_${sw}`, true);
}

/**
 * Inhalts-Flags der Choir-Mappe fuer die Choere eines Dienstes (collectPdfUrls-Optionen).
 * Mehrere Choere an einem Dienst: gedruckt wird, was mindestens einer braucht.
 */
export function choirPdfFlags(choirIds = []) {
    const ids = (choirIds || []).map(String).filter(Boolean);
    const on = (sw) => (ids.length ? ids.some(id => choirPdfSwitch(id, sw)) : choirPdfSwitch(null, sw));
    return {
        includeMassParts: on('acclamations'),
        includeChoirPiece: on('choir_piece'),
        includeChildrenDismissal: on('children_dismissal'),
        includeOciaDismissal: on('ocia_dismissal'),
    };
}

/** Schalter eines Chors speichern (legt den AppConfig-Eintrag beim ersten Mal an). */
export async function saveChoirPdfSwitch(choirId, sw, on) {
    const key = keyOf(choirId, sw);
    const value = on ? '1' : '0';
    const cur = raw(key);
    if (cur === value) return true;
    if (cur === null) {
        const label = CHOIR_PDF_SWITCHES.find(s => s[0] === sw)?.[1] || sw;
        return configService.create({
            key, value, type: 'boolean', category: 'pdf',
            label: `Choir PDF: ${label}`, description: `Choir ${choirId}: print in the Choir PDF`
        });
    }
    return configService.set(key, value);
}
