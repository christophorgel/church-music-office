/**
 * /src/core/ModalBehaviors.js
 * Reusable behavior plugins for service modals (both hardcoded and layout-based).
 *
 * Each behavior is a self-contained plugin that can be activated
 * from the Modal Builder via toggles + parameters in layout.behaviors[].
 *
 * Convention:
 *   behaviorRegistry[name] = {
 *       label,            // Human-readable name (for builder UI)
 *       description,      // What it does
 *       params,           // Optional parameter definitions
 *       init(ctx)         // Called once when modal opens; ctx has references to everything
 *   }
 *
 *   ctx = {
 *       dlg,              // Dialog DOM element
 *       prefix,           // Element ID prefix (e.g., 'wedding')
 *       service,          // Service data object
 *       record,           // Full service record (fields)
 *       layout,           // Layout JSON
 *       worksData,        // Works array
 *       composerData,     // Composer array
 *       categoryData,     // Category array
 *       searchableInstances, // Map of SearchableSelect instances
 *       isViewOnly,       // Boolean
 *       saveFn,           // async (silent?) => void
 *       getField,         // (record, key) => value
 *       getCategoryId,    // (name) => id
 *       params,           // Behavior-specific parameters from layout
 *   }
 */

import { dataService } from '/src/core/data-service.js';
import { liturgicalDateOfRecord } from '/src/core/liturgical-date.js';
import { liturgicalSeason } from '/src/core/LiturgicalCalculator.js';
import { notify } from '/src/core/notifications.js';
import { logger } from '/src/core/logger.js';
import { modalManager } from '/src/components/modal-manager.js';
import { authService } from '/src/core/auth-service.js';
import { escapeHtml } from '/src/core/utils.js';
import { weekdayOrNone } from '/src/core/parish-time.js';
import { deriveOccasionFromDate } from '/src/core/occasion-key.js';
import { getChoirIdsForService } from '/src/core/service-choirs.js';
import { isEnsemble, ensembleIdSet, onlyChoirIds, groupNoun } from '/src/core/group-type.js';

// ============================================================
// BEHAVIOR REGISTRY
// ============================================================
import { behaviorRegistry } from '/src/core/behavior-registry.js';
export { behaviorRegistry };
import '/src/core/behaviors/choir-suggestions.js';  // self-registering
import '/src/core/behaviors/archive.js';            // self-registering
import '/src/core/behaviors/service-emails.js';      // self-registering
import '/src/core/behaviors/lessons-carols.js';
import '/src/core/behaviors/concert-duration.js';
import '/src/core/behaviors/concert-more-pieces.js';
import '/src/core/behaviors/creche-blessing.js';   // self-registering (Heiligabend: Blessing of the Crèche)   // self-registering (Konzert: Gesamtlaufzeit, Zeit bis zur Messe)   // self-registering (Lessons and Carols: Lesungen zweispaltig, „+ Add lesson")
import '/src/core/behaviors/rehearsal-print.js';
import '/src/core/behaviors/move-pieces-up.js';   // self-registering („Move pieces up“ im Proben-Fenster)
import '/src/core/behaviors/sub-conductor.js';   // self-registering („Substitute conductor“ im Proben-Fenster)  // self-registering („Print plan“ im Proben-Fenster)
import '/src/core/behaviors/rehearsal-service-music.js';  // self-registering („Service music“ im Proben-Fenster)
import '/src/core/behaviors/work-scoring.js';   // self-registering („🎼“ Besetzung je Stück im Dienst-Dialog, 13.12.2026)
import '/src/core/behaviors/last-changed.js';  // self-registering („Last changed … by …“ im Dienst- und Werk-Dialog)
import '/src/core/behaviors/label-row-align.js';  // self-registering (Feldköpfe einer Zeile gleich hoch, 15.12.2026)

// ============================================================
// 0. AI REPERTOIRE SUGGEST (A1)
// ============================================================
behaviorRegistry['ai-repertoire-suggest'] = {
    label: '✨ AI Repertoire Suggest',
    description: 'Button: AI suggests 4 hymn slots based on readings + season',
    hasButton: true,
    defaultPosition: 'header',
    params: {},
    async init(ctx) {
        const btnId = `btn${capitalize(ctx.prefix)}AiRepertoire`;
        const btn = ctx.dlg.querySelector(`#${btnId}`)
                 || ctx.dlg.querySelector('[data-behavior="ai-repertoire-suggest"]');
        if (!btn || ctx.isViewOnly) return;

        btn.onclick = async () => {
            try {
                const { showAIRepertoireModal } = await import('/src/components/AIRepertoireModal.js');
                showAIRepertoireModal(ctx.service?.id, async (fields) => {
                    // Lokal die music-selects updaten
                    for (const [dbKey, workId] of Object.entries(fields || {})) {
                        const fieldId = dbKey.replace(/^Hymn/, 'Hymn'); // entspricht der id
                        const sel = document.getElementById(`${ctx.prefix}Details${fieldId}`);
                        if (sel) {
                            sel.value = String(workId);
                            ctx.searchableInstances?.[fieldId]?.refresh?.();
                        }
                    }
                });
            } catch (e) {
                logger.error('AI-Repertoire-Modal failed', e);
                notify.error('Could not load AI suggestions');
            }
        };
    }
};

// ============================================================
// 1. MASS SETTING LOADER
// ============================================================
behaviorRegistry['mass-setting-loader'] = {
    label: 'Mass Setting Loader',
    description: 'Button to load predefined liturgy settings (Kyrie, Gloria, Holy, etc.)',
    hasButton: true,
    defaultPosition: 'header',
    params: {
        buttonId: { type: 'string', default: 'btnMassSetting' },
        fieldMapping: { type: 'object', default: null }
    },
    async init(ctx) {
        const btnId = ctx.params?.buttonId || `btn${capitalize(ctx.prefix)}MassSetting`;
        const btn = ctx.dlg.querySelector(`#${btnId}`) || ctx.dlg.querySelector('[data-behavior="mass-setting-loader"]');
        if (!btn || ctx.isViewOnly) return;

        // Mapping: Messteil-Name → layout field.id
        const NINOX_TO_FIELD_ID = {
            'Kyrie': 'Kyrie',
            'Gloria': 'Gloria',
            'Holy': 'Holy',
            'Mystery of Faith': 'MysteryOfFaith',
            'Amen': 'Amen',
            'Lamb of God': 'Agnus'
        };

        btn.onclick = async () => {
            try {
                const { showMassSettingLoader } = await import('/src/components/MassSettingLoader.js');
                await showMassSettingLoader({
                    onSelect: (setting) => {
                        let applied = 0;
                        for (const [ninoxField, fieldId] of Object.entries(NINOX_TO_FIELD_ID)) {
                            const val = setting[ninoxField] ?? setting?.fields?.[ninoxField];
                            if (!val) continue;
                            const selectId = `${ctx.prefix}Details${fieldId}`;
                            const select = document.getElementById(selectId);
                            if (!select) {
                                logger.warn(`MassSettingLoader: select #${selectId} not found`);
                                continue;
                            }
                            select.value = String(val);
                            if (ctx.searchableInstances[fieldId]?.refresh) {
                                ctx.searchableInstances[fieldId].refresh();
                            }
                            applied++;
                        }
                        // Gospel Acclamation der Vertonung (Fastenzeit: Lenten) — nur in ein leeres Feld,
                        // die Sonntags-Akklamation mit Vers hat Vorrang
                        const gaSel = document.getElementById(`${ctx.prefix}DetailsAlleluia`);
                        const lent = liturgicalSeason(liturgicalDateOfRecord(ctx.record)) === 'LENT';
                        const ga = setting[lent ? 'Lenten Gospel Acclamation' : 'Gospel Acclamation'];
                        if (gaSel && !gaSel.value && ga) {
                            if (![...gaSel.options].some(o => o.value === String(ga))) {
                                const w = (dataService.get('Works') || []).find(x => String(x.id ?? x.WorksID) === String(ga));
                                gaSel.add(new Option(w?.Title || w?.fields?.Title || `Work ${ga}`, String(ga)));
                            }
                            gaSel.value = String(ga);
                            ctx.searchableInstances.Alleluia?.refresh?.();
                            applied++;
                        }
                        logger.info(`MassSettingLoader: applied ${applied} fields (prefix=${ctx.prefix})`);
                    }
                });
                // Wochenend-Nebenmesse: die gesetzten Felder gelten als vom Nutzer beruehrt (wkSplitFields)
                document.querySelector('[data-weekend-nav="1"]')?._wkTouch?.();
                ctx.saveFn(true);
            } catch (e) {
                logger.error('MassSettingLoader failed', e);
                notify.error('Could not load mass settings');
            }
        };
    }
};

// E-Mail-/Download-Behaviors → ausgelagert nach behaviors/service-emails.js
// ============================================================
// 5. READINGS SECTION
// ============================================================
behaviorRegistry['readings-section'] = {
    label: 'Readings Section',
    description: 'Show liturgical readings (Lesung 1, 2, Evangelium, Psalm) with USCCB link + auto Gospel Verse',
    params: {},
    async init(ctx) {
        const prefix = ctx.prefix;

        /* What the liturgical calendar has for the day: the dialog shows its Gospel verse (unless
           the service has one of its own) and marks the readings the service has differently. */
        const serviceDate = liturgicalDateOfRecord(ctx.record);   // Sa-Vorabendmesse → Sonntag
        if (serviceDate) {
            try {
                const { PlanGenerator } = await import('/modules/Services/PlanGenerator.js');
                const data = await PlanGenerator.loadLiturgicalData();
                const entry = PlanGenerator.findLiturgicalEntry(serviceDate, data);
                const cycle = PlanGenerator.getLiturgicalYear(serviceDate);

                ctx.showCalendarReadings?.(entry || null, cycle);

                if (entry) {
                    const entryId = entry.LiturgicalCalendarID || entry.id;

                    // Auto-Pull Reading Number aus dem Standard-Hymnal (ReadingNumbers-Tabelle).
                    // Feste Feste nutzen Cycle 'ALL', sonst A/B/C.
                    const readingNumEl = document.getElementById(`${prefix}DetailsReadingNumber`);
                    if (readingNumEl) {
                        const rnCycle = entry.DateType === 'FIXED' ? 'ALL' : cycle;
                        try {
                            const res = await fetch(`/api/reading-numbers.php?action=lookup&litCalId=${encodeURIComponent(entryId)}&cycle=${encodeURIComponent(rnCycle)}`, { credentials: 'same-origin' });
                            const d = await res.json().catch(() => null);
                            const central = d?.number || '';
                            readingNumEl.dataset.rnLitCalId = entryId;
                            readingNumEl.dataset.rnCycle = rnCycle;
                            readingNumEl.dataset.rnHymnal = d?.hymnal || '';
                            readingNumEl.dataset.rnCentralEmpty = central ? 'false' : 'true';
                            // Prefill nur wenn das Feld leer ist (kein service-spezifischer Wert vorhanden)
                            if (!readingNumEl.value.trim() && central) readingNumEl.value = central;
                            // Learn-as-you-go: Eingabe in die zentrale Tabelle zurückschreiben,
                            // aber NUR wenn dort noch nichts stand (sonst ist es ein Einzel-Override).
                            if (!ctx.isViewOnly && !readingNumEl._rnWired) {
                                readingNumEl._rnWired = true;
                                readingNumEl.addEventListener('blur', async () => {
                                    const val = readingNumEl.value.trim();
                                    if (readingNumEl.dataset.rnCentralEmpty !== 'true' || !val || !readingNumEl.dataset.rnHymnal) return;
                                    // Readings of its own (a votive Mass): the number is not the one of the day
                                    if (ctx.hasOwnReadings?.()) return;
                                    try {
                                        await fetch('/api/reading-numbers.php', {
                                            method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
                                            body: JSON.stringify({ action: 'upsert', hymnal: Number(readingNumEl.dataset.rnHymnal), litCalId: Number(readingNumEl.dataset.rnLitCalId), cycle: readingNumEl.dataset.rnCycle, value: val })
                                        });
                                        readingNumEl.dataset.rnCentralEmpty = 'false';   // Vorlage jetzt gesetzt
                                    } catch (e) { logger.warn('readings-section: reading number write-back failed', e); }
                                });
                            }
                        } catch (e) { logger.warn('readings-section: reading number lookup failed', e); }
                    }
                }
            } catch (e) {
                logger.warn('readings-section: Failed to read the liturgical calendar', e);
            }
        }

        // USCCB link button
        const linkBtn = ctx.dlg.querySelector(`#${prefix}LinkBtn, [data-behavior="usccb-link"]`);
        if (linkBtn) {
            if (serviceDate) {
                const [year, month, day] = serviceDate.split('-');
                const mm = month.padStart(2, '0');
                const dd = day.padStart(2, '0');
                const yy = year.slice(-2);
                linkBtn.onclick = () => window.open(
                    `https://bible.usccb.org/bible/readings/${mm}${dd}${yy}.cfm`, '_blank'
                );
            } else {
                linkBtn.onclick = () => notify.warning('No service date available');
            }
        }

        // 🧠 AI Overview — Klick auf das Gehirn-Icon generiert die Besprechung
        // (gedacht v.a. wenn die Übersicht noch leer ist; erlaubt aber auch Neu-Generierung).
        const aiBtn = ctx.dlg.querySelector(`#${prefix}AiOverviewBtn`);
        const aiTextarea = document.getElementById(`${prefix}DetailsReadingsSummary`);
        if (aiBtn && aiTextarea) {
            aiBtn.onclick = async (e) => {
                e.preventDefault();
                if (aiBtn.classList.contains('loading')) return;
                // The readings the server writes an overview from (api/readings-overview-lib.php)
                if (!['Lesung 1', 'Psalm', 'Lesung 2', 'Evangelium'].some(key => String(ctx.getField(ctx.record, key) || '').trim())) {
                    notify.warning('No readings available to summarize yet.');
                    return;
                }
                // Busy from the click on, not only once the dialog gets to it: a second click waits
                aiBtn.classList.add('loading');
                const prevPlaceholder = aiTextarea.placeholder;
                aiTextarea.placeholder = 'Generating…';
                try {
                    // Written by the dialog, after its saves: for the readings as they are stored now
                    const outcome = await ctx.refreshReadingsOverview();
                    if (outcome === 'written') notify.success('AI overview created.');
                    else notify.error('Could not create AI overview.');
                } catch (err) {
                    logger.error('[readings-section] AI overview failed', err);
                    notify.error('Could not create AI overview.');
                } finally {
                    aiBtn.classList.remove('loading');
                    aiTextarea.placeholder = prevPlaceholder;
                }
            };
        }

    }
};

// ============================================================
// 6. CHOIR MULTISELECT
// ============================================================
behaviorRegistry['choir-multiselect'] = {
    label: 'Choir Multiselect',
    description: 'Dropdown to select one or more choirs for a service',
    hasButton: true,
    defaultPosition: 'header',
    params: {
        containerId: { type: 'string', default: null },
        showWarmUp: { type: 'boolean', default: true }
    },
    async init(ctx) {
        const containerId = ctx.params?.containerId || `${ctx.prefix}DetailsChoirMs`;
        const container = ctx.dlg.querySelector(`#${containerId}, [data-behavior="choir-multiselect"]`);
        if (!container) return;

        let choirsData = await dataService.load('Choirs');
        if (!choirsData?.length) return;

        const { getChoirIdsForService, setChoirsForService } = await import('/src/core/service-choirs.js');
        // OLQA-Wochenende: der Chor gehoert zur links gewaehlten Messe (dlg.dataset.wkMassId), nicht zum Master
        const targetId = () => ctx.dlg.dataset.wkMassId || ctx.service.id;
        // … ebenso die Warm-up-Zeiten: frisch aus dem Dienste-Cache der gewaehlten Messe
        const targetRecord = () => {
            const sid = String(targetId());
            const r = (dataService.get('Dienste') || []).find(d => String(d.id ?? d.fields?.DiensteID ?? d.DiensteID) === sid);
            return r ? (r.fields ? { ...r.fields, id: r.id } : r) : ctx.record;
        };
        const selectedIds = getChoirIdsForService(targetId());

        // Nur Chöre mit Flag „Selectable for services" (Choirs.ShowInYearCalendar, + bereits zugewiesene,
        // damit man sie noch abwählen kann).
        choirsData = choirsData.filter(c => {
            const cid = String(c.id || c.ChoirsID || c.ChoirID);
            const flag = c.ShowInYearCalendar ?? c.fields?.ShowInYearCalendar;
            const show = flag == null ? true : !!Number(flag);
            return show || selectedIds.includes(cid);
        });

        const trigger = container.querySelector('.choir-ms-trigger') || container;
        const dropdown = container.querySelector('.choir-ms-dropdown');
        if (!dropdown) return;

        // Chöre zuerst, dann Ensembles (eigene Überschrift, wenn es beide gibt)
        const ensIds = ensembleIdSet(choirsData);
        choirsData = [...choirsData.filter(c => !isEnsemble(c)), ...choirsData.filter(isEnsemble)];
        const bothKinds = ensIds.size > 0 && ensIds.size < choirsData.length;
        let lastKind = null;

        // Render choir checkboxes
        dropdown.innerHTML = '';
        for (const choir of choirsData) {
            const kind = isEnsemble(choir) ? 'Ensembles' : 'Choirs';
            if (bothKinds && kind !== lastKind) {
                const head = document.createElement('div');
                head.className = 'choir-ms-group';
                head.textContent = kind;
                head.style.cssText = 'font-size:.7rem;font-weight:700;text-transform:uppercase;letter-spacing:.04em;color:#6b7280;padding:6px 10px 2px;';
                dropdown.appendChild(head);
            }
            lastKind = kind;
            const choirId = String(choir.id || choir.ChoirsID || choir.ChoirID);
            const name = choir.Name || choir.fields?.Name;
            const color = choir.Color || choir.fields?.Color || '#cc9500';

            const item = document.createElement('label');
            item.className = 'choir-ms-item';

            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.dataset.choirId = choirId;
            cb.checked = selectedIds.includes(choirId);
            if (ctx.isViewOnly) cb.disabled = true;

            const dot = document.createElement('span');
            dot.className = 'choir-ms-dot';
            dot.style.background = color;

            const nameSpan = document.createElement('span');
            nameSpan.textContent = name;

            item.append(cb, dot, nameSpan);

            if (!ctx.isViewOnly) {
                cb.onchange = async () => {
                    updateDisplay();
                    updateChoirVisibility(false);   // Anthem/Sidebar sofort (DOM-basiert) anpassen
                    updateWarmUpVisibility();       // Show/hide per-choir warmup fields
                    updateWarmUpNote();             // Dual-Warm-Up-Hinweis (SL + Church Choir)
                    const ids = getSelectedIds();
                    const sid = targetId();
                    try {
                        await setChoirsForService(sid, ids);
                        const fields = { WithChoir: ids.length > 0 };
                        await fetch(`/api/db-proxy.php?table=Dienste&id=${sid}`, {
                            method: 'PUT',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ fields })
                        });
                        dataService.updateLocalRecord('Dienste', sid, fields);
                        await dataService.load('ServiceChoirs', true);
                        ctx.dlg._wkSetChoir?.(sid, ids.length > 0);   // Messe-Leiste + Offertory-Feld nachziehen
                        updateChoirVisibility(true);   // jetzt Cache frisch → Vorschläge ggf. neu laden
                    } catch (e) {
                        logger.error('Choir save failed', e);
                        notify.error('Failed to save choir selection');
                    }
                };
            }
            dropdown.appendChild(item);
        }

        // Toggle dropdown
        trigger.onclick = (e) => {
            e.stopPropagation();
            dropdown.classList.toggle('open');
        };
        const onDocClick = (e) => {
            if (!e.target.closest(`#${containerId}`)) dropdown.classList.remove('open');
        };
        document.addEventListener('click', onDocClick);
        // Per-open listener on document: remove on close, it would otherwise keep this dialog's DOM alive.
        ctx.dlg?.addEventListener('modal-closed', () => document.removeEventListener('click', onDocClick), { once: true });

        function getSelectedIds() {
            return Array.from(dropdown.querySelectorAll('input:checked')).map(cb => cb.dataset.choirId);
        }

        function updateDisplay() {
            const checked = Array.from(dropdown.querySelectorAll('input:checked'));
            const textEl = trigger.querySelector('.choir-ms-text');
            // Kopfzeile + Chor-Felder heißen „Ensemble", wenn nur Ensembles gewählt sind
            const noun = groupNoun(getSelectedIds(), ensIds);
            const staticLabel = container.querySelector('.choir-ms-static-label');
            if (staticLabel) staticLabel.textContent = noun === 'Choir' ? 'Choir(s)' : noun;
            for (const fid of ['PostCommunionAnthem']) {
                const lbl = ctx.dlg.querySelector(`.music-field-row[data-field="${fid}"] .field-label`);
                const txt = lbl && [...lbl.childNodes].find(n => n.nodeType === 3 && n.data.trim());
                if (!txt) continue;
                if (lbl.dataset.origLabel === undefined) lbl.dataset.origLabel = txt.data;
                txt.data = noun === 'Ensemble' ? lbl.dataset.origLabel.replace(/Choir/g, 'Ensemble') : lbl.dataset.origLabel;
            }
            if (textEl) {
                textEl.textContent = checked.length === 0
                    ? 'None selected'
                    : checked.map(cb => {
                        const label = cb.closest('.choir-ms-item');
                        return label?.querySelector('span:last-child')?.textContent || '?';
                    }).join(', ');
            }
        }

        // Kein Chor ausgewählt → Chorvorschläge-Sidebar verstecken; bei Auswahl wieder einblenden
        // (+ Vorschläge laden). Das Chorstueck ist das Chorwerk im Offertory (ein Feld fuer alle).
        function updateChoirVisibility(refreshSugg) {
            // Chorvorschläge nur für echte Chöre — ein Ensemble braucht keine
            const hasChoir = onlyChoirIds(getSelectedIds(), ensIds).length > 0;
            const sidebar = ctx.dlg.querySelector('.choir-sugg-sidebar');
            if (!sidebar) return;
            // Wochenende: Spalte bleibt stehen, ohne Chor nur ein Platzhalter-Hinweis
            if (ctx.dlg.dataset.weekendNav === '1') {
                sidebar.style.display = '';
                ctx.dlg.querySelector('.main-content-grid')?.classList.add('cols-2');
                sidebar.classList.toggle('wk-no-choir', !hasChoir);
                // Platzhalter braucht die volle Spalte: ohne Chor gilt immer die ausgeklappte Breite (CSS .wk-nochoir)
                ctx.dlg.classList.toggle('wk-nochoir', !hasChoir);
                if (hasChoir && refreshSugg) { try { behaviorRegistry['choir-suggestions']?.init?.(ctx); } catch (e) { /* noop */ } }
                return;
            }
            if (!hasChoir) {
                sidebar.style.display = 'none';
                ctx.dlg.querySelector('.main-content-grid')?.classList.remove('cols-2');
            } else if (refreshSugg) {
                sidebar.style.display = '';
                ctx.dlg.querySelector('.main-content-grid')?.classList.add('cols-2');
                try { behaviorRegistry['choir-suggestions']?.init?.(ctx); } catch (e) { /* noop */ }
            }
        }

        updateDisplay();
        updateChoirVisibility(false);
        // Messe-Leiste (OLQA): beim Wechsel der Messe die Chor-Haken dieser Messe zeigen
        ctx.dlg._choirMsSelect = (sid) => {
            const ids = getChoirIdsForService(sid);
            dropdown.querySelectorAll('input[type="checkbox"]').forEach(cb => { cb.checked = ids.includes(cb.dataset.choirId); });
            updateDisplay();
            updateChoirVisibility(true);   // Chorvorschlaege fuer den Chor DIESER Messe (neu laden, falls andere Chöre)
            try { refreshWarmUpValues(); updateWarmUpVisibility(); updateWarmUpNote(); } catch { /* vor dem Aufbau der Warm-up-Felder */ }
        };
        // Note: updateWarmUpVisibility is defined later, after WarmUp fields are created
        const parseWarmUpData = (val) => {
            if (!val) return {};
            if (typeof val === 'object') return val;
            try {
                if (val.startsWith('{')) return JSON.parse(val);
            } catch { /* fallback */ }
            return {};
        };

        const getWarmUpForChoir = (choirId) => {
            const data = parseWarmUpData(ctx.getField(targetRecord(), 'WarmUp'));
            return data[choirId] || '';
        };

        const setWarmUpForChoir = (choirId, time) => {
            const data = parseWarmUpData(ctx.getField(targetRecord(), 'WarmUp'));
            if (time) data[choirId] = time;
            else delete data[choirId];
            return Object.keys(data).length > 0 ? JSON.stringify(data) : null;
        };

        // WarmUp time fields (one per choir, shown only when selected, inline layout)
        const showWarmUp = ctx.params?.showWarmUp !== false;
        const warmUpLabel = container.querySelector('.choir-warmup-label');
        if (warmUpLabel) warmUpLabel.style.display = 'none';  // Hide old label

        const warmUpContainer = document.createElement('div');
        warmUpContainer.className = 'choir-warmup-container';

        // Create WarmUp input for each choir (inline: label + input, before the dropdown)
        const warmUpControls = {};
        for (const choir of choirsData) {
            const choirId = String(choir.id || choir.ChoirsID || choir.ChoirID);
            const name = choir.Name || choir.fields?.Name || 'Choir';
            const shortName = name.includes('Section') ? 'S.L.' : (name.includes('Church') ? 'Choir' : name);

            const fieldDiv = document.createElement('div');
            fieldDiv.className = 'choir-warmup-field';
            fieldDiv.dataset.choirId = choirId;

            const label = document.createElement('label');
            label.className = 'choir-warmup-label-inline';
            label.textContent = shortName;

            const input = document.createElement('input');
            input.type = 'text';
            input.className = 'form-control choir-warmup-per-choir';
            input.dataset.choirId = choirId;
            input.placeholder = '—';

            fieldDiv.append(label, input);
            warmUpContainer.appendChild(fieldDiv);

            warmUpControls[choirId] = { input, label: name, fullName: name };
        }

        if (choirsData.length > 0) {
            // Insert warm-up fields before the static "Choir(s)" label, so order is:
            // [Choir input] [S.L. input]  CHOIR(S)  [dropdown ▾]
            const staticLabel = container.querySelector('.choir-ms-static-label');
            container.insertBefore(warmUpContainer, staticLabel || container.querySelector('.choir-ms-wrapper'));
        }

        // Attach US time input to each choir's warmup field
        const { attachUsTimeInput } = await import('/src/core/us-datetime.js');

        // Check if this is a dual warm-up scenario (Church + SL)
        const selectedNames = getSelectedIds().map(id => warmUpControls[id]?.fullName || '').map(n => String(n || '').toLowerCase());
        const isDualScenario = selectedNames.some(n => n.includes('church')) && selectedNames.some(n => n.includes('section'));

        for (const choirId in warmUpControls) {
            const input = warmUpControls[choirId].input;
            const ctrl = attachUsTimeInput(input, { showPreview: false });
            warmUpControls[choirId]._usCtrl = ctrl;

            // Set preset values for dual warm-up (Church 09:15, SL 08:30)
            let value = getWarmUpForChoir(choirId);
            if (!value && isDualScenario) {
                const name = String(warmUpControls[choirId].fullName || '').toLowerCase();
                if (name.includes('section')) value = '08:30';
                else if (name.includes('church')) value = '09:15';
            }
            ctrl.setValue(value);

            if (!ctx.isViewOnly) {
                input.onblur = async () => {
                    const time = ctrl.getValue();
                    const newVal = setWarmUpForChoir(choirId, time);
                    const sid = targetId();
                    await fetch(`/api/db-proxy.php?table=Dienste&id=${sid}`, {
                        method: 'PUT',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ fields: { WarmUp: newVal } })
                    });
                    dataService.updateLocalRecord('Dienste', sid, { WarmUp: newVal });
                };
            } else {
                input.disabled = true;
            }
        }

        // Messe-Leiste: Warm-up-Zeiten der gewaehlten Messe zeigen
        function refreshWarmUpValues() {
            for (const choirId in warmUpControls) warmUpControls[choirId]._usCtrl?.setValue(getWarmUpForChoir(choirId));
        }

        // Show/hide warmup fields based on choir selection (via CSS class)
        const updateWarmUpVisibility = () => {
            const selected = getSelectedIds();
            warmUpContainer.classList.toggle('is-hidden', selected.length === 0);
            for (const choirId in warmUpControls) {
                const field = warmUpContainer.querySelector(`[data-choir-id="${choirId}"]`);
                if (field) field.classList.toggle('is-hidden', !selected.includes(choirId));
            }
        };

        // ── Dual-Warm-Up-Hinweis (Section Leaders + Church Choir) ──
        // Regel zentral in /src/core/warmup-rules.js — hier nur Anzeige + Auto-Set.
        const { getWarmUpSchedule, formatWarmUpSchedule } = await import('/src/core/warmup-rules.js');

        // Styles laden (Modal kann aus Services ODER Overview geöffnet werden,
        // daher eigenes kleines Stylesheet statt Modul-CSS)
        if (!document.getElementById('warmupNoteStyles')) {
            const lnk = document.createElement('link');
            lnk.id = 'warmupNoteStyles';
            lnk.rel = 'stylesheet';
            const v = document.querySelector('meta[name="app-version"]')?.content || Date.now();
            lnk.href = '/src/core/warmup-note.css?v=' + v;
            document.head.appendChild(lnk);
        }

        const choirById = {};
        for (const choir of choirsData) {
            const cid = String(choir.id || choir.ChoirsID || choir.ChoirID);
            choirById[cid] = {
                name: choir.Name || choir.fields?.Name || '',
                warmUpTime: choir.WarmUpTime || choir.fields?.WarmUpTime || ''
            };
        }

        function currentWarmUpValue() {
            // Return earliest time from per-choir warmup fields
            const selected = getSelectedIds();
            for (const choirId of selected) {
                const ctrl = warmUpControls[choirId]?._usCtrl;
                if (ctrl) {
                    const val = ctrl.getValue();
                    if (val) return val;
                }
            }
            return '';
        }

        async function autoSetEarliestWarmUp(time) {
            // No longer needed with per-choir fields
            // (users set per-choir times directly)
            return;
        }

        function updateWarmUpNote() {
            // Badge removed - users enter values directly in per-choir fields
            return;
        }

        updateWarmUpNote();
        updateWarmUpVisibility();  // Initial state: show/hide fields based on current selection
    }
};

// ============================================================
// 7. TIME VALIDATION
// ============================================================
behaviorRegistry['time-validation'] = {
    label: 'Time Range Validation',
    description: 'Validate Von/Bis time pairs for chronological order',
    params: {
        pairCount: { type: 'number', default: 5 }
    },
    init(ctx) {
        const pairCount = ctx.params?.pairCount || 5;
        const prefix = ctx.prefix;

        function validate() {
            let lastBisTime = 0;
            for (let i = 1; i <= pairCount; i++) {
                const vonEl = document.getElementById(`${prefix}DetailsVon${i}`);
                const bisEl = document.getElementById(`${prefix}DetailsBis${i}`);
                if (!vonEl || !bisEl) continue;

                vonEl.classList.remove('error');
                bisEl.classList.remove('error');

                const vonTime = timeToMinutes(vonEl.value);
                const bisTime = timeToMinutes(bisEl.value);

                if (vonEl.value && bisEl.value && vonTime > bisTime) {
                    vonEl.classList.add('error');
                    bisEl.classList.add('error');
                }
                if (vonEl.value && lastBisTime > 0 && vonTime < lastBisTime) {
                    vonEl.classList.add('error');
                }
                if (bisEl.value) lastBisTime = bisTime;
            }
        }

        for (let i = 1; i <= pairCount; i++) {
            const vonEl = document.getElementById(`${prefix}DetailsVon${i}`);
            const bisEl = document.getElementById(`${prefix}DetailsBis${i}`);
            if (vonEl) vonEl.onblur = () => { validate(); ctx.saveFn(true); };
            if (bisEl) bisEl.onblur = () => { validate(); ctx.saveFn(true); };
        }

        validate();
    }
};




// ============================================================
// 9a-bis. ONE & DONE INVITE
// ============================================================
behaviorRegistry['oneanddone-invite'] = {
    label: 'One & Done Invite',
    description: 'Email invitation to all configured choirs about this One & Done service',
    hasButton: true,
    defaultPosition: 'footer',
    params: {},
    async init(ctx) {
        const btnId = `btn${capitalize(ctx.prefix)}OneAndDone`;
        const btn = ctx.dlg.querySelector(`#${btnId}, [data-behavior="oneanddone-invite"]`);
        if (!btn || ctx.isViewOnly) return;

        btn.onclick = async () => {
            btn.disabled = true;
            const originalText = btn.textContent;
            btn.textContent = 'Loading...';
            try {
                const [{ buildOneAndDoneEmailBody }, { showEmailModal }, { configService }, { dataService }] = await Promise.all([
                    import('/modale/ServiceMailHelper.js'),
                    import('/modale/Email.js'),
                    import('/src/core/config-service.js'),
                    import('/src/core/data-service.js')
                ]);

                // Load configured recipient choirs (JSON array of ChoirIDs)
                const raw = configService.get('email_oneanddone_choirs', '');
                let choirIds = [];
                try {
                    choirIds = raw ? JSON.parse(raw) : [];
                } catch { choirIds = []; }
                if (!Array.isArray(choirIds) || choirIds.length === 0) {
                    notify.warning('No recipient choirs configured. Set them in Settings → Email Templates → One & Done.');
                    return;
                }
                const choirIdSet = new Set(choirIds.map(String));

                const [choirMembers, benutzer, worksData, composerData] = await Promise.all([
                    dataService.load('ChoirMembers'),
                    dataService.load('Benutzer'),
                    dataService.load('Works'),
                    dataService.load('Composer')
                ]);

                // De-dup recipients by lowercased email
                const seen = new Set();
                const recipients = [];
                for (const m of (choirMembers || [])) {
                    if (!choirIdSet.has(String(m.ChoirID))) continue;
                    if (m.Active === false || m.Active === 'false') continue;
                    const u = (benutzer || []).find(b => String(b.id) === String(m.BenutzerID));
                    const email = (u?.Email || '').trim();
                    if (!email) continue;
                    const key = email.toLowerCase();
                    if (seen.has(key)) continue;
                    seen.add(key);
                    const name = `${u.Vorname || ''} ${u.Nachname || ''}`.trim() || email;
                    recipients.push({ name, email });
                }
                if (recipients.length === 0) {
                    notify.warning('No recipients with valid email addresses found.');
                    return;
                }

                // Build subject + body using THIS service's data
                const musicFields = {
                    HymnOffertory: { dbKey: 'Offertory' },
                    PostCommunionAnthem: { dbKey: 'PostCommunionAnthem' }
                };
                // Wochenend-Fenster: Datum/Uhrzeit/Warm-up der gewählten Messe (z. B. 10:15), nicht des Masters;
                // Musik aus dem eigenen Eintrag der Messe, sonst vom Master
                let rec = ctx.record?.fields ? { ...ctx.record.fields, id: ctx.record.id } : (ctx.record || {});
                const wkId = ctx.dlg.dataset.wkMassId;
                if (wkId && String(wkId) !== String(rec.id ?? rec.DiensteID ?? '')) {
                    const r = (dataService.get('Dienste') || []).find(d => String(d.id ?? d.fields?.DiensteID ?? d.DiensteID) === String(wkId));
                    const own = r ? (r.fields ? { ...r.fields, id: r.id } : r) : {};
                    rec = { ...rec, ...Object.fromEntries(Object.entries(own).filter(([, v]) => v !== null && v !== undefined && v !== '')) };
                }
                const { subject, bodyHtml } = buildOneAndDoneEmailBody(
                    rec, musicFields, worksData || [], composerData || []
                );

                await showEmailModal({
                    recipients,
                    subject,
                    bodyText: bodyHtml,
                    webhookUrl: configService.get('kantor_webhook'),
                    customData: { StatusHook: 'OnlyMail' }
                });
            } catch (e) {
                logger.error('OneAndDoneInvite failed', e);
                notify.error('Could not prepare invitation: ' + e.message);
            } finally {
                btn.disabled = false;
                btn.textContent = originalText;
            }
        };
    }
};

// archive-* Behaviors → ausgelagert nach behaviors/archive.js
// ============================================================
// HELPERS
// ============================================================

export function _esc(s) {
    const d = document.createElement('div');
    d.textContent = s || '';
    return d.innerHTML;
}

export function capitalize(str) {
    return str.charAt(0).toUpperCase() + str.slice(1);
}

function timeToMinutes(timeStr) {
    if (!timeStr) return 0;
    const [hours, minutes] = timeStr.split(':').map(Number);
    return hours * 60 + (minutes || 0);
}

/**
 * Build a MUSIC_FIELDS-compatible object from a layout JSON
 */
export function buildMusicFieldsFromLayout(layout) {
    if (!layout?.sections) return {};
    const { MUSIC_FIELD_REGISTRY } = window.__musicFieldRegistry || {};
    const musicFields = {};
    for (const section of layout.sections) {
        for (const field of (section.fields || [])) {
            if (field.type === 'music-select') {
                const registryEntry = MUSIC_FIELD_REGISTRY?.[field.registryKey] || {};
                musicFields[field.id] = {
                    dbKey: field.dbKey || registryEntry.dbKey || field.registryKey || field.id,
                    label: field.label || registryEntry.label || field.id,
                    category: field.overrides?.category || registryEntry.category || 'all',
                    acclamation: !!field.overrides?.acclamation,
                    freeTextDbKey: field.freeTextDbKey || null,  // Freitext-Slot (-8) → Text-Spalte
                    layoutOrder: !!registryEntry.layoutOrder     // Lessons and Carols: Reihenfolge = Layout
                };
            } else if (field.type === 'dismissal') {
                // Dismissal als Music-Field für Cantor-PDF mitnehmen.
                // `isDismissal: true` markiert es (Mappen-Reihenfolge, Choir-Schalter).
                const kind = field.dismissalKind === 'ocia' ? 'ocia' : 'children';
                const dbKey = kind === 'ocia' ? 'OCIADismissalWorkID' : 'ChildrenDismissalWorkID';
                const defaultLabel = kind === 'ocia' ? 'OCIA Dismissal' : "Children's Dismissal";
                musicFields[field.id] = {
                    dbKey,
                    label: field.label || defaultLabel,
                    category: 'dismissal',
                    acclamation: false,
                    isDismissal: true,
                };
            }
        }
    }
    return musicFields;
}

// Expose registry reference for buildMusicFieldsFromLayout
import { MUSIC_FIELD_REGISTRY } from '/src/core/MusicFieldRegistry.js';
window.__musicFieldRegistry = { MUSIC_FIELD_REGISTRY };

// ============================================================
// BEHAVIOR RUNNER
// ============================================================

/**
 * Initialize all behaviors defined in a layout
 * @param {string[]} behaviorNames - Array of behavior names or objects { name, params }
 * @param {Object} ctx - Context object passed to each behavior's init()
 */
export async function initBehaviors(behaviorNames, ctx) {
    if (!behaviorNames?.length) return;

    for (const entry of behaviorNames) {
        const name = typeof entry === 'string' ? entry : entry.name;
        const params = typeof entry === 'string' ? {} : (entry.params || {});

        const behavior = behaviorRegistry[name];
        if (!behavior) {
            logger.debug(`[ModalBehaviors] Unknown behavior: ${name}`);
            continue;
        }

        try {
            await behavior.init({ ...ctx, params });
        } catch (e) {
            logger.error(`[ModalBehaviors] Failed to init behavior '${name}'`, e);
        }
    }
}

// choir-suggestions → ausgelagert nach behaviors/choir-suggestions.js

/**
 * Get list of all available behaviors (for builder UI)
 */
export function getAvailableBehaviors() {
    return Object.entries(behaviorRegistry).map(([name, def]) => ({
        name,
        label: def.label,
        description: def.description,
        params: def.params || {},
        hasButton: def.hasButton || false,
        defaultPosition: def.defaultPosition || 'footer'
    }));
}
