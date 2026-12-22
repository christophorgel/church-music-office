/**
 * /src/components/MassSettingLoader.js
 * Lädt Standard Mass Settings aus IndexedDB und füllt die Dropdowns aus
 */

import { logger } from '/src/core/logger.js';
import { notify } from '/src/core/notifications.js';
import { modalManager } from '/src/components/modal-manager.js';
import { dataService } from '/src/core/data-service.js';
import { configService } from '/src/core/config-service.js';

// Standard-Memorial-Acclamation fuer ALLE Vertonungen (AppConfig), 'A' | 'B' | 'C' | ''
const MEMORIAL_CONFIG_KEY = 'mass_default_memorial';

// ============================================================
// CONSTANTS
// ============================================================

// Mapping von Ninox Feldnamen zu ServiceModal Select IDs
const FIELD_MAPPING = {
    'Kyrie': 'detailsKyrie',
    'Gloria': 'detailsGloria',
    'Holy': 'detailsHoly',
    'Mystery of Faith': 'detailsMystery',
    'Amen': 'detailsAmen',
    'Lamb of God': 'detailsAgnus'
};

// ============================================================
// API FUNCTIONS
// ============================================================

/**
 * Helper: Holt Feldwert aus flacher oder nested Struktur
 */
function getField(record, key) {
    if (!record) return null;
    // Flache Struktur (aus Share-Link)
    if (record[key] !== undefined) return record[key];
    // Nested .fields Struktur (aus API)
    if (record.fields?.[key] !== undefined) return record.fields[key];
    return null;
}


// Rubrik, in der die Messvertonungen liegen. Ein Haupteintrag = eine Vertonung,
// seine Untereintraege = die einzelnen Saetze.
const MASS_CATEGORY = 'liturgy (mass settings)';

// Satz -> Erkennungsmuster im Titel. Die REIHENFOLGE zaehlt: spezifische Wendungen
// zuerst, sonst schluckt /holy/ das „Holy, Holy, Holy" einer Mystery-Zeile und /amen/
// wuerde „Concluding Doxology and Amen" an sich reissen.
const SLOT_PATTERNS = [
    ['Lamb of God',      /lamb of god|agnus/i],
    ['Gloria',           /gloria|glory to god/i],
    ['Kyrie',            /kyrie|kýrie|lord,? have mercy/i],
    ['Holy',             /sanctus|holy/i],
    ['Mystery of Faith', /memorial acclamation|mystery of faith|when we eat|we proclaim|save us/i],
    ['Amen',             /amen/i],
];

// Works.MassPart → Satz des Loaders (Gospel Acclamations/Intercessions haben keinen Satz)
const SLOT_FOR_PART = {
    'Kyrie': 'Kyrie', 'Glory to God': 'Gloria', 'Holy': 'Holy', 'Amen': 'Amen', 'Lamb of God': 'Lamb of God',
    'Memorial Acclamation A': 'Mystery of Faith', 'Memorial Acclamation B': 'Mystery of Faith', 'Memorial Acclamation C': 'Mystery of Faith',
    'Gospel Acclamation': 'Gospel Acclamation', 'Lenten Gospel Acclamation': 'Lenten Gospel Acclamation',
};
const MEMORIAL_RE = /^Memorial Acclamation ([ABC])$/;

function slotForTitle(title) {
    const t = String(title || '');
    for (const [slot, re] of SLOT_PATTERNS) if (re.test(t)) return slot;
    return null;
}

function recId(w) {
    return w?.WorksID ?? w?.id ?? getField(w, 'WorksID');
}

/**
 * Baut die Mass Settings aus der Werk-Rubrik „Liturgy (Mass Settings)".
 *
 * Frueher kam die Liste aus der Tabelle StandartSettings — ein zweiter, von Hand
 * gepflegter Ort neben dem Archiv. Jetzt ist die Rubrik selbst die Quelle: jeder
 * Haupteintrag mit Untereintraegen ist eine Vertonung, der Satz ergibt sich aus dem
 * Titel. Eine neue Messe anzulegen heisst damit nur noch: Werke einsortieren.
 *
 * Rueckgabeform bleibt die der alten Tabelle ({ Title, Kyrie, Gloria, Holy,
 * 'Mystery of Faith', Amen, 'Lamb of God' }), damit Anzeige und Aufrufer unveraendert bleiben.
 */
async function fetchMassSettings() {
    const [works, categories] = await Promise.all([
        dataService.load('Works'),
        dataService.load('Category'),
    ]);
    const cat = (categories || []).find(c =>
        String(getField(c, 'Category') || '').trim().toLowerCase() === MASS_CATEGORY);
    if (!cat) {
        logger.warn('MassSettingLoader: category "Liturgy (Mass Settings)" not found');
        return [];
    }
    const catId = String(cat.CategoryID ?? cat.id);

    // Untereintraege nach Haupteintrag buendeln.
    const kidsByParent = new Map();
    for (const w of (works || [])) {
        const pid = getField(w, 'ParentWorkID');
        if (!pid) continue;
        if (!kidsByParent.has(String(pid))) kidsByParent.set(String(pid), []);
        kidsByParent.get(String(pid)).push(w);
    }

    const settings = [];
    for (const w of (works || [])) {
        if (String(getField(w, 'CategoryID')) !== catId) continue;
        if (getField(w, 'ParentWorkID')) continue;                 // nur Haupteintraege
        const kids = kidsByParent.get(String(recId(w))) || [];
        if (!kids.length) continue;                                // Einzelstuecke sind keine Vertonung

        const setting = { id: recId(w), Title: getField(w, 'Title') || 'Untitled' };
        // Bei mehreren Kandidaten je Satz — die Heritage Mass hat drei Mystery-Varianten
        // („We proclaim", „When we eat", „Save us Savior") — gewinnt der als PREFERRED
        // markierte Satz. Das ist derselbe Stern wie im Archiv („Mark as Preferred" bzw.
        // ★ Favorite im Werk-Dialog): einmal setzen, und der Loader nimmt kuenftig diese Variante.
        // Ist keiner markiert, entscheidet die kleinste Werk-ID — stabil und vorhersagbar.
        const gewicht = (k) => (Number(getField(k, 'Preferred')) === 1 ? 0 : 1);
        const kandidaten = [...kids].sort((a, b) =>
            gewicht(a) - gewicht(b) || Number(recId(a)) - Number(recId(b)));
        for (const k of kandidaten) {
            // Feste Rolle (Works.MassPart) vor Titel-Erkennung
            const slot = SLOT_FOR_PART[getField(k, 'MassPart')] || slotForTitle(getField(k, 'Title'));
            if (slot && !setting[slot]) setting[slot] = recId(k);
        }
        // Memorial Acclamation A/B/C zur Auswahl im Loader (Standard = ★ Preferred, s. oben)
        setting.memorials = kids
            .map(k => ({ letter: (String(getField(k, 'MassPart') || '').match(MEMORIAL_RE) || [])[1], id: recId(k) }))
            .filter(m => m.letter)
            .sort((a, b) => a.letter.localeCompare(b.letter));
        // Globaler Standard (oben im Loader) vor ★ Preferred / kleinster ID
        const def = String(configService.get(MEMORIAL_CONFIG_KEY, '') || '').toUpperCase();
        const pick = setting.memorials.find(m => m.letter === def);
        if (pick) setting['Mystery of Faith'] = pick.id;
        settings.push(setting);
    }
    settings.sort((a, b) => String(a.Title).localeCompare(String(b.Title)));
    logger.info(`MassSettingLoader: built ${settings.length} settings from category ${catId}`);
    return settings;
}

// ============================================================
// MODAL
// ============================================================

function ensureMassSettingModal() {
    let modal = document.getElementById('massSettingLoaderModal');
    if (modal) return modal;

    modal = document.createElement('div');
    modal.id = 'massSettingLoaderModal';
    // Einheitlich über den modal-manager: .mm-modal liefert Position (mittig auf Content-Fläche),
    // Hintergrund, Rahmen, Radius, Schatten, max-height. Hier nur Breite + Mindesthöhe.
    modal.className = 'mm-modal';
    // Groesser (Badges einer Vertonung in EINER Zeile) und vertikal mittig
    modal.style.cssText = `
        width: min(720px, calc(100vw - var(--sidebar-w, 0px) - 32px));
        top: 50%;
        transform: translateY(-50%);
        max-height: 88vh;
    `;

    modal.innerHTML = `
        <div style="padding:20px 24px; border-bottom:1px solid rgba(0,0,0,0.06);">
            <h3 style="margin:0 0 8px 0; font-size:18px; font-weight:600;">🎵 Load Mass Setting</h3>
            <p style="margin:0; font-size:14px; color:#6b7280;">Select a preset to fill all Mass parts at once</p>
            <div id="massSettingMemorial" style="display:flex; align-items:center; gap:6px; margin-top:12px; font-size:13px; color:#6b7280;">
                <span>Default Memorial Acclamation:</span>
                ${['A', 'B', 'C'].map(l => `<button type="button" data-mem="${l}" title="Use Memorial Acclamation ${l} for every Mass setting that has it" style="min-width:32px; padding:3px 10px; border-radius:8px; border:1px solid rgb(var(--brand-rgb) / 0.5); background:transparent; color:#1e293b; cursor:pointer; font-size:13px; font-weight:600;">${l}</button>`).join('')}
            </div>
        </div>

        <div style="padding:20px 24px; overflow-y:auto; flex:1 1 auto; min-height:0;">
            <div id="massSettingList" style="display:flex; flex-direction:column; gap:10px;">
                <div style="text-align:center; padding:20px; color:#6b7280;">
                    Loading settings...
                </div>
            </div>
        </div>

        <div style="display:flex; justify-content:flex-end; padding:16px 24px; border-top:1px solid rgba(0,0,0,0.06);">
            <button type="button" data-action="cancel" style="
                padding:10px 20px; background:transparent; border:1px solid #4b5563;
                color:#6b7280; border-radius:8px; cursor:pointer; font-size:14px;
            ">Cancel</button>
        </div>
    `;

    document.body.appendChild(modal);
    return modal;
}

/**
 * Renders the list of available Mass Settings
 */
function renderMassSettingList(settings, onSelect) {
    const listEl = document.getElementById('massSettingList');

    if (!settings || settings.length === 0) {
        listEl.innerHTML = `
            <div style="text-align:center; padding:20px; color:#6b7280;">
                No Mass Settings found
            </div>
        `;
        return;
    }

    listEl.innerHTML = '';

    settings.forEach(setting => {
        const name = getField(setting, 'Title') || getField(setting, 'Name') || `Setting #${setting.id || setting.StandartSettingID}`;

        // Build preview of what's included
        const parts = [];
        if (getField(setting, 'Kyrie')) parts.push('Kyrie');
        if (getField(setting, 'Gloria')) parts.push('Gloria');
        if (getField(setting, 'Holy')) parts.push('Holy');
        if (getField(setting, 'Mystery of Faith')) parts.push('Mystery');
        if (getField(setting, 'Amen')) parts.push('Amen');
        if (getField(setting, 'Lamb of God')) parts.push('Agnus');
        if (getField(setting, 'Gospel Acclamation')) parts.push('Alleluia');
        if (getField(setting, 'Lenten Gospel Acclamation')) parts.push('Lenten Accl.');

        // Karte statt <button>, weil die A/B/C-Auswahl darin eigene Buttons hat
        const btn = document.createElement('div');
        btn.setAttribute('role', 'button');
        btn.tabIndex = 0;
        btn.style.cssText = `
            display:flex; flex-direction:column; gap:8px; padding:16px;
            background:rgba(0,0,0,0.04); border:1px solid rgba(0,0,0,0.08);
            border-radius:10px; cursor:pointer; text-align:left; color:#1e293b;
            transition: all 0.2s; width:100%;
        `;

        btn.innerHTML = `
            <div style="font-weight:600; font-size:15px;">${name}</div>
            <div style="display:flex; flex-wrap:wrap; gap:6px;">
                ${parts.map(p => `<span style="background:rgb(var(--brand-rgb) / 0.2); padding:2px 8px; border-radius:10px; font-size:12px;">${p}</span>`).join('')}
            </div>
        `;

        btn.addEventListener('keydown', (e) => { if (e.key === 'Enter') onSelect(setting); });

        btn.addEventListener('mouseenter', () => {
            btn.style.borderColor = 'rgb(var(--brand-rgb) / 0.5)';
            btn.style.background = 'rgb(var(--brand-rgb) / 0.1)';
        });

        btn.addEventListener('mouseleave', () => {
            btn.style.borderColor = 'rgba(0,0,0,0.08)';
            btn.style.background = 'rgba(0,0,0,0.04)';
        });

        btn.addEventListener('click', () => onSelect(setting));

        listEl.appendChild(btn);
    });
}

/**
 * Applies a Mass Setting to the ServiceModal dropdowns
 * @returns {Array<{ninoxField:string, selectId:string, worksId:string}>}
 */
function applyMassSetting(setting, searchableInstances = {}) {
    const applied = [];

    logger.info('MassSettingLoader: Applying setting', setting);

    for (const [ninoxField, selectId] of Object.entries(FIELD_MAPPING)) {
        const worksId = getField(setting, ninoxField);
        if (!worksId) continue;

        const select = document.getElementById(selectId);
        if (!select) continue;

        // Set the value
        select.value = String(worksId);

        // If using SearchableSelect, refresh it
        const fieldKey = selectId.replace('details', '');
        if (searchableInstances[fieldKey]?.refresh) {
            searchableInstances[fieldKey].refresh();
        }

        applied.push({ ninoxField, selectId, worksId: String(worksId) });
        logger.info(`MassSettingLoader: Set ${ninoxField} -> ${selectId} = ${worksId}`);
    }

    return applied;
}

// ============================================================
// MAIN EXPORT
// ============================================================

/**
 * Shows the Mass Setting selection modal
 * @param {Object} options - Either a map of SearchableSelect instances (legacy)
 *                           or an options object with { onSelect, searchableInstances }
 * @returns {Promise<false | Array>} false if cancelled, else list of applied fields
 */
export async function showMassSettingLoader(options = {}) {
    // Support both legacy call (searchableInstances) and new call ({ onSelect })
    const onSelect = typeof options.onSelect === 'function' ? options.onSelect : null;
    const searchableInstances = onSelect ? {} : options;

    const modal = ensureMassSettingModal();

    return new Promise(async (resolve) => {
        let done = false;

        const close = (result) => {
            if (done) return;
            done = true;
            modalManager.close(modal);
            resolve(result);
        };

        // Anzeige + Backdrop + ESC + Scroll-Lock + Zentrierung (auf Content-Fläche) komplett über modal-manager
        modalManager.open(modal, {
            closeOnBackdrop: true,
            closeOnEsc: true,
            onClose: () => {
                if (!done) { done = true; resolve(false); }
            }
        });

        // Cancel button
        modal.querySelector('[data-action="cancel"]').onclick = () => close(false);

        // Standard-Memorial-Acclamation (gilt fuer alle Vertonungen), gespeichert in AppConfig
        const memBox = modal.querySelector('#massSettingMemorial');
        const paintMem = () => {
            const cur = String(configService.get(MEMORIAL_CONFIG_KEY, '') || '').toUpperCase();
            memBox.querySelectorAll('[data-mem]').forEach(b => {
                const on = b.dataset.mem === cur;
                b.style.background = on ? 'rgb(var(--brand-rgb))' : 'transparent';
                b.style.color = on ? '#fff' : '#1e293b';
            });
        };
        memBox.querySelectorAll('[data-mem]').forEach(b => {
            b.onclick = async () => {
                const ok = await configService.set(MEMORIAL_CONFIG_KEY, b.dataset.mem);
                if (!ok) { notify.error('Could not save the default'); return; }
                paintMem();
                notify.success(`Memorial Acclamation ${b.dataset.mem} is now the default`);
            };
        });
        paintMem();

        // Load settings from IndexedDB
        try {
            const settings = await fetchMassSettings();

            renderMassSettingList(settings, async (selectedSetting) => {
                const name = getField(selectedSetting, 'Title') || getField(selectedSetting, 'Name') || 'Mass Setting';
                // Standard ggf. gerade eben oben umgestellt → hier erneut anwenden
                const def = String(configService.get(MEMORIAL_CONFIG_KEY, '') || '').toUpperCase();
                const pick = (selectedSetting.memorials || []).find(m => m.letter === def);
                if (pick) selectedSetting['Mystery of Faith'] = pick.id;

                if (onSelect) {
                    // Custom handler (used by SchoolServiceModal)
                    await onSelect(selectedSetting);
                    notify.success(`${name} applied`);
                    close(true);
                } else {
                    // Default: apply via FIELD_MAPPING (used by ServiceModal)
                    const applied = applyMassSetting(selectedSetting, searchableInstances);
                    notify.success(`${name} applied (${applied.length} fields)`);
                    close(applied);
                }
            });

        } catch (error) {
            logger.error('MassSettingLoader: Failed to load settings', error);
            document.getElementById('massSettingList').innerHTML = `
                <div style="text-align:center; padding:20px; color:#ef4444;">
                    Failed to load settings: ${error.message}
                </div>
            `;
        }
    });
}

