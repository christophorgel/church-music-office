/**
 * Kasualien (Beerdigung, Hochzeit) — die EINE Liste für Anlass, Schlagwort, Bezeichnung und
 * Gottesdiensttyp, dazu die benannten Typ-Nummern. Gespiegelt aus api/rituals.php;
 * scripts/tests/test-rituals.php prüft, dass beide gleich sind.
 * Ohne Abhängigkeiten, damit auch Node-Tests (payroll-rules) es laden können.
 */

export const SVC_FUNERAL     = 7;
export const SVC_WEDDING     = 8;
export const SVC_CONCERT     = 9;    // Konzert: der eine Kalender-Eintrag eines Recitals/einer Vermietung (api/concert-service-lib.php)
export const SVC_SCHOOL      = 10;
export const SVC_QUINCEANERA = 15;

/** Privatgeschäft zwischen Familie und Musikern: kein Payroll, Zusatzmusiker, Pfarrkalender-Sync. */
export const PRIVATE_SERVICE_TYPES = [SVC_FUNERAL, SVC_WEDDING, SVC_QUINCEANERA];

export const RITUALS = [
    { key: 'LITYEAR/FUNERAL', tag: 'funeral', label: 'Funeral', serviceType: SVC_FUNERAL },
    { key: 'LITYEAR/WEDDING', tag: 'wedding', label: 'Wedding', serviceType: SVC_WEDDING },
];

/** Kasualie zu einem Gottesdiensttyp (Dienste.Auswahl) oder null. */
export const ritualByServiceType = (type) => RITUALS.find(r => r.serviceType === Number(type)) || null;

/** Kasualie zu einem Schlagwort ('wedding', 'funeral') oder null. */
export const ritualByTag = (tag) => RITUALS.find(r => r.tag === String(tag || '').toLowerCase()) || null;
