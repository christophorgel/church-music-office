/**
 * /src/core/service-types.js
 * Central Service Type Helper
 *
 * Loads ServiceTypes from DB and provides lookup functions.
 * All modules should import from here instead of hardcoding type codes.
 */

import { dataService } from './data-service.js';
import { logger } from './logger.js';

// ============================================================
// INTERNAL STATE
// ============================================================

let typesMap = null; // Map<number, { name, shortLabel, icon, modal, category }>

// Hardcoded defaults (used as fallback before DB is loaded)
const DEFAULTS = {
    1:  { name: 'Saturday 5:00 PM',        shortLabel: 'Vigil',    icon: '⛪', category: 'service' },
    2:  { name: 'Sunday 7:30 AM',          shortLabel: 'Early',    icon: '⛪', category: 'service' },
    3:  { name: 'Sunday 9:30 AM',          shortLabel: 'Main',     icon: '⛪', category: 'service' },
    4:  { name: 'Extra Service',            shortLabel: 'Extra',    icon: '⛪', category: 'service' },
    5:  { name: 'Choir Rehearsal',          shortLabel: 'Choir',    icon: '🎵', category: 'rehearsal' },
    6:  { name: 'Section Leader Rehearsal', shortLabel: 'SL',       icon: '🎵', category: 'rehearsal' },
    7:  { name: 'Funeral Service',          shortLabel: 'Funeral',  icon: '🕯️', category: 'special' },
    8:  { name: 'Wedding Service',          shortLabel: 'Wedding',  icon: '💒', category: 'special' },
    9:  { name: 'Concert',                  shortLabel: 'Concert',  icon: '🎶', category: 'special' },
    10: { name: 'School Mass',              shortLabel: 'School',   icon: '🏫', category: 'service' }
};

// Title written into Dienste.Feast for new school services (type 10), bare or as
// "School Mass (<feast>)". Display text only: code identifies school services by type 10.
export const SCHOOL_MASS_TITLE = 'School Mass';

// Category → CSS class mapping
const CATEGORY_CSS = {
    'service':   'type-service',
    'rehearsal': 'type-rehearsal',
    'special':   'type-special'
};

// ============================================================
// LOAD
// ============================================================

/**
 * Load ServiceTypes from database. Call once at app startup.
 */
export async function loadServiceTypes() {
    try {
        const data = await dataService.load('ServiceTypes', true);

        if (!data || !Array.isArray(data) || data.length === 0) {
            logger.warn('[ServiceTypes] No data from DB, using defaults');
            buildFromDefaults();
            return;
        }

        typesMap = new Map();

        // Start with defaults so codes without DB records are covered
        for (const [code, def] of Object.entries(DEFAULTS)) {
            typesMap.set(Number(code), { ...def, modal: '' });
        }

        // Override with DB data
        for (const item of data) {
            const code = Number(item.ServiceTypesID || item.id);
            if (!code) continue;

            const def = DEFAULTS[code] || {};

            typesMap.set(code, {
                name:       item.Service    || def.name       || `Type ${code}`,
                shortLabel: item.ShortLabel  || def.shortLabel || '',
                icon:       item.Icon        || def.icon       || '',
                modal:      item.Modal       || '',
                category:   item.Category    || def.category   || 'service'
            });
        }

        logger.info(`[ServiceTypes] Loaded ${typesMap.size} types (${data.length} from DB)`);
    } catch (error) {
        logger.error('[ServiceTypes] Failed to load, using defaults', error);
        buildFromDefaults();
    }
}

function buildFromDefaults() {
    typesMap = new Map();
    for (const [code, def] of Object.entries(DEFAULTS)) {
        typesMap.set(Number(code), { ...def, modal: '' });
    }
}

// Ensure map is initialized (lazy fallback)
function ensureMap() {
    if (!typesMap) buildFromDefaults();
}

// ============================================================
// LOOKUP FUNCTIONS
// ============================================================

/**
 * Get the full display name for a type code.
 * e.g. "Saturday 5:00 PM", "Choir Rehearsal"
 */
export function getTypeName(code) {
    ensureMap();
    const entry = typesMap.get(Number(code));
    return entry?.name || 'Service';
}

/**
 * Get the short label for compact displays.
 * e.g. "Vigil", "Early", "Main", "SL"
 */
export function getTypeShortLabel(code) {
    ensureMap();
    const entry = typesMap.get(Number(code));
    return entry?.shortLabel || '';
}

/**
 * Get the category: "service", "rehearsal", or "special"
 */
export function getTypeCategory(code) {
    ensureMap();
    const entry = typesMap.get(Number(code));
    return entry?.category || 'service';
}

/**
 * Get CSS class for styling: "type-service", "type-rehearsal", "type-special"
 */
export function getTypeCssClass(code) {
    return CATEGORY_CSS[getTypeCategory(code)] || '';
}

/**
 * Check if this is a special/non-regular type (codes 5-10 originally).
 * Uses category: anything that is NOT "service" is considered special.
 */
export function isSpecialType(code) {
    const cat = getTypeCategory(code);
    return cat !== 'service';
}

