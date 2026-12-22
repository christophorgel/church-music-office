/**
 * warmup-rules.js — Zentrale Warm-Up-Logik pro Chor.
 *
 * Regel: Wenn Section Leaders UND Church Choir gemeinsam an einem
 * Sonntagsdienst singen, gilt ein gestaffeltes Warm-Up:
 *   Section Leaders → 08:30, Church Choir → 09:15.
 * Sonst gilt das Standard-WarmUpTime des Chors bzw. das WarmUp-Feld
 * des Dienstes.
 *
 * Verwendet von: Services (Modal), YearCalendar.
 */

export const CHOIR_NAME_CHURCH = 'Church Choir';
export const CHOIR_NAME_SECTION_LEADERS = 'Section Leaders';

const DUAL_WARMUP = {
    [CHOIR_NAME_SECTION_LEADERS]: '08:30',
    [CHOIR_NAME_CHURCH]: '09:15',
};

function norm(name) {
    return String(name || '').trim().toLowerCase();
}

/**
 * Liefert die Warm-Up-Zeiten pro Chor für einen Dienst.
 *
 * @param {number[]} choirIds      Zugewiesene Chor-IDs des Dienstes
 * @param {Object}   choirMap      { id: { name, warmUpTime, ... } } oder { id: ChoirRecord }
 * @param {string|Object} serviceWarmUp Dienste.WarmUp (kann String (legacy), JSON string, oder Object sein)
 * @returns {{ isDual: boolean, entries: Array<{choirId:number, name:string, time:string}> }}
 */
export function getWarmUpSchedule(choirIds, choirMap, serviceWarmUp = '') {
    const ids = (choirIds || []).map(Number).filter(Boolean);
    const entries = [];

    // Parse WarmUp: legacy string, JSON string, or object
    let wuMap = {};
    let fallbackTime = '';
    if (serviceWarmUp) {
        if (typeof serviceWarmUp === 'object') {
            wuMap = serviceWarmUp;
        } else if (typeof serviceWarmUp === 'string') {
            if (serviceWarmUp.startsWith('{')) {
                try {
                    wuMap = JSON.parse(serviceWarmUp);
                } catch {
                    fallbackTime = String(serviceWarmUp).slice(0, 5);
                }
            } else {
                fallbackTime = String(serviceWarmUp).slice(0, 5);
            }
        }
    }

    const nameOf = (id) => {
        const c = choirMap?.[id] || {};
        return c.name || c.Name || '';
    };
    const defaultTimeOf = (id) => {
        const c = choirMap?.[id] || {};
        const t = c.warmUpTime || c.WarmUpTime || '';
        return String(t).slice(0, 5);
    };

    const names = ids.map(id => norm(nameOf(id)));
    const isDual = names.includes(norm(CHOIR_NAME_SECTION_LEADERS))
        && names.includes(norm(CHOIR_NAME_CHURCH));

    for (const id of ids) {
        const name = nameOf(id);
        let time = '';

        // 1. Check if WarmUp has per-choir override
        if (wuMap[String(id)]) {
            time = String(wuMap[String(id)]).slice(0, 5);
        }
        // 2. If dual warm-up, use staggered times
        else if (isDual) {
            const key = Object.keys(DUAL_WARMUP).find(k => norm(k) === norm(name));
            time = key ? DUAL_WARMUP[key] : (fallbackTime || defaultTimeOf(id));
        }
        // 3. Use fallback time from WarmUp field
        else if (fallbackTime) {
            time = fallbackTime;
        }
        // 4. Use default time from Choir definition
        else {
            time = defaultTimeOf(id);
        }

        entries.push({ choirId: id, name, time });
    }

    return { isDual, entries };
}

/**
 * Kompakte Textdarstellung, z.B. "SL 8:30 · Choir 9:15".
 */
export function formatWarmUpSchedule(schedule) {
    if (!schedule || !schedule.entries.length) return '';
    if (!schedule.isDual) {
        const t = schedule.entries.find(e => e.time)?.time;
        return t ? `Warm-up ${t}` : '';
    }
    return schedule.entries
        .filter(e => e.time)
        .map(e => `${shortChoirName(e.name)} ${e.time}`)
        .join(' · ');
}

function shortChoirName(name) {
    const n = norm(name);
    if (n === norm(CHOIR_NAME_SECTION_LEADERS)) return 'SL';
    if (n === norm(CHOIR_NAME_CHURCH)) return 'Choir';
    return name;
}
