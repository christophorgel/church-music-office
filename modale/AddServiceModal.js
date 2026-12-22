/**
 * /modale/AddServiceModal.js
 * Modal zum Erstellen eines neuen Dienstes
 * Logik-Update: Spezifische Konfigurationen je nach Service-Typ.
 * 
 * FIXED: 
 * - Ort field removed (doesn't exist in Ninox)
 * - Cache sync: dataService wird jetzt auch aktualisiert
 * - Keine temp_ IDs mehr - wenn keine echte ID, force reload
 */

import { notify } from '/src/core/notifications.js';
import { logger } from '/src/core/logger.js';
import { modalManager } from '/src/components/modal-manager.js';
import { dataService } from '/src/core/data-service.js';
import { setChoirsForService } from '/src/core/service-choirs.js';
import { getTypeCategory, SCHOOL_MASS_TITLE } from '/src/core/service-types.js';
import { CHOIR_NAME_SECTION_LEADERS } from '/src/core/warmup-rules.js';
import { attachUsDateInput, attachUsTimeInput, parseUsDate, parseUsTime } from '/src/core/us-datetime.js';
import { PlanGenerator } from '/modules/Services/PlanGenerator.js';
import { dayParts, parishToday, parseDay, weekdayOf } from '/src/core/parish-time.js';

// ServiceTypes.Auswahl = 6 („Section Leader Rehearsal"). Der Typ kodiert bereits die Gruppe,
// die probt — dieselbe Konvention wie in YearCalendar/Dashboard/BudgetPlanning.
const SECTION_LEADER_REHEARSAL_TYPE = 6;

let modalElement = null;
let serviceTypesRef = [];
let choirsData = [];
let dateCtrl = null;
let timeCtrl = null;
let warmUpCtrl = null;
let pendingOrdoData = null;

function ensureStylesLoaded() {
    return new Promise((resolve) => {
        const existing = document.getElementById('add-service-modal-css');
        if (existing) {
            // Bereits geladen (oder im Ladevorgang) → kein Race mehr nötig.
            ensureModalElement();
            resolve();
            return;
        }
        const head = document.getElementsByTagName('head')[0];
        const link = document.createElement('link');
        link.id = 'add-service-modal-css';
        link.rel = 'stylesheet';
        link.type = 'text/css';
        link.href = '/modale/styles/add-service-modal.css';
        link.media = 'all';
        // Erst öffnen, wenn das Stylesheet wirklich da ist — sonst zeigt der erste
        // Aufruf nur den grauen Backdrop ohne gestyltes Modal.
        const done = () => { ensureModalElement(); resolve(); };
        link.onload = done;
        link.onerror = done;
        head.appendChild(link);
    });
}

function ensureModalElement() {
    if (document.getElementById('add-service-modal')) {
        modalElement = document.getElementById('add-service-modal');
        return;
    }

    // HTML UPDATE: IDs für Labels und Config-Group hinzugefügt
    const html = `
    <div id="add-service-modal" class="add-service-dialog">
        <div class="modal-content">
            <div class="modal-header">
                <h2>➕ Add New Service</h2>
                <button class="close-btn" data-action="close">×</button>
            </div>
            
            <div class="modal-body">
                <div class="form-row">
                    <div class="form-group">
                        <label>Date *</label>
                        <input type="text" id="newServiceDate" class="form-control">
                    </div>
                    <div class="form-group">
                        <label>Time *</label>
                        <input type="text" id="newServiceTime" class="form-control">
                    </div>
                </div>

                <div class="form-row">
                    <div class="form-group">
                        <label>Type *</label>
                        <select id="newServiceType" class="form-control"></select>
                    </div>

                    <div class="form-group hidden" id="warmUpGroup">
                        <label>Warm-Up Time</label>
                        <input type="text" id="newServiceWarmUp" class="form-control">
                    </div>
                </div>

                <div class="form-group hidden" id="ordoPreviewGroup">
                    <div id="ordoPreviewBox" class="ordo-preview-box">
                        <span class="ordo-preview-feast" id="ordoPreviewFeast"></span>
                        <span class="ordo-preview-readings" id="ordoPreviewReadings"></span>
                    </div>
                </div>

                <div class="form-group" id="configGroup">
                    <label>Configuration</label>
                    <div class="checkbox-grid">
                        <label id="lblWithChoir" class="checkbox-item"><input type="checkbox" id="chkWithChoir"> With Choir</label>
                        <label id="lblNoRehearsal" class="checkbox-item"><input type="checkbox" id="chkNoRehearsal"> No Rehearsal</label>
                    </div>
                </div>

                <div class="form-group hidden" id="choirGroup">
                    <label>Choir(s)</label>
                    <div class="choir-ms-wrapper" id="newServiceChoirMs">
                        <div class="choir-ms-trigger" id="newServiceChoirMsTrigger">
                            <span class="choir-ms-text">– Select Choir(s) –</span>
                            <span class="choir-ms-arrow">&#9662;</span>
                        </div>
                        <div class="choir-ms-dropdown" id="newServiceChoirMsDropdown"></div>
                    </div>
                </div>

                <div class="form-group">
                    <label>Notes</label>
                    <textarea id="newServiceNotes" class="form-control" style="height: auto; min-height: 80px;" rows="2" placeholder="Internal notes..."></textarea>
                </div>
            </div>

            <div class="modal-footer">
                <button class="btn ghost" data-action="close">Cancel</button>
                <button id="btnSaveService" class="btn primary">Create Service</button>
            </div>
        </div>
    </div>
    `;

    document.body.insertAdjacentHTML('beforeend', html);
    modalElement = document.getElementById('add-service-modal');

    modalElement.querySelectorAll('[data-action="close"]').forEach(btn => btn.addEventListener('click', close));
    modalElement.querySelector('#btnSaveService').addEventListener('click', handleSave);

    // Auch bei ESC/Backdrop-Close (läuft nicht über close()) das body-Dropdown einklappen.
    modalElement.addEventListener('modal-closed', () => {
        document.querySelector('#newServiceChoirMsDropdown')?.classList.remove('open');
    });

    // Listener: Wenn Typ geändert wird -> UI anpassen
    modalElement.querySelector('#newServiceType').addEventListener('change', updateUIState);

    // Listener: Wenn Checkboxen geändert werden -> WarmUp und Choir prüfen
    ['#chkWithChoir'].forEach(sel => {
        modalElement.querySelector(sel)?.addEventListener('change', () => {
            checkWarmUpVisibility();
            checkChoirVisibility();
        });
    });

    const triggerAutoDetect = () => {
        const typeId = parseInt(modalElement.querySelector('#newServiceType').value);
        if (getTypeCategory(typeId) === 'rehearsal') autoDetectRehearsalChoir();
        else autoDetectChoir();
        fetchOrdoPreview();
    };

    modalElement.querySelector('#newServiceType').addEventListener('change', fetchOrdoPreview);

    dateCtrl = attachUsDateInput(modalElement.querySelector('#newServiceDate'), { onChange: triggerAutoDetect });
    timeCtrl = attachUsTimeInput(modalElement.querySelector('#newServiceTime'), { onChange: triggerAutoDetect });
    warmUpCtrl = attachUsTimeInput(modalElement.querySelector('#newServiceWarmUp'));
}

/**
 * ZENTRALE UI LOGIK
 * Steuert welche Checkboxen sichtbar sind und ob WarmUp angezeigt wird
 */
function updateUIState() {
    const typeSelect = modalElement.querySelector('#newServiceType');
    const typeId = parseInt(typeSelect.value);
    const category = getTypeCategory(typeId);

    const configGroup = modalElement.querySelector('#configGroup');
    const warmUpGroup = modalElement.querySelector('#warmUpGroup');
    const choirGroup = modalElement.querySelector('#choirGroup');

    // Labels holen
    const lblWithChoir = modalElement.querySelector('#lblWithChoir');
    const lblNoRehearsal = modalElement.querySelector('#lblNoRehearsal');

    // Helper zum Zeigen/Verstecken
    const show = (el) => { if (el) el.classList.remove('hidden'); };
    const hide = (el) => { if (el) el.classList.add('hidden'); };

    // --- REGELN ANWENDEN ---

    if (typeId === 4) {
        // === EXTRA SERVICE ===
        // WithChoir: ja, NoRehearsal: nein
        configGroup.classList.remove('hidden');
        show(lblWithChoir);
        hide(lblNoRehearsal);
        modalElement.querySelector('#chkNoRehearsal').checked = false;
        checkWarmUpVisibility();
        checkChoirVisibility();

    } else if (typeId === 9) {
        // === CONCERT ===
        // WithChoir: ja, NoRehearsal: nein, WarmUp: immer an
        configGroup.classList.remove('hidden');
        show(lblWithChoir);
        hide(lblNoRehearsal);
        modalElement.querySelector('#chkNoRehearsal').checked = false;
        warmUpGroup.classList.remove('hidden');
        checkChoirVisibility();

    } else if (category === 'rehearsal') {
        // === CHOIR REHEARSAL / SECTION LEADER ===
        // Kein WithChoir, NoRehearsal zeigen, Choir-Chips direkt sichtbar
        configGroup.classList.remove('hidden');
        hide(lblWithChoir);
        show(lblNoRehearsal);
        modalElement.querySelector('#chkWithChoir').checked = false;
        hide(warmUpGroup);
        warmUpCtrl?.setValue(null);
        // Choir-Gruppe direkt anzeigen (ohne WithChoir-Abhängigkeit)
        if (choirGroup) choirGroup.classList.remove('hidden');
        autoDetectRehearsalChoir();

    } else if (category === 'special' || typeId === 10) {
        // === FUNERAL, WEDDING, SCHOOL, other special ===
        // Keine Configuration, kein WarmUp, kein Choir
        hide(configGroup);
        hide(warmUpGroup);
        if (choirGroup) hide(choirGroup);

        // Reset Inputs
        modalElement.querySelector('#chkWithChoir').checked = false;
        modalElement.querySelector('#chkNoRehearsal').checked = false;
        warmUpCtrl?.setValue(null);
        resetChoirSelection();

    } else {
        // Regular services (1, 2, 3 etc.)
        configGroup.classList.remove('hidden');
        show(lblWithChoir);
        show(lblNoRehearsal);
        checkWarmUpVisibility();
        checkChoirVisibility();
    }
}

// Prüft WarmUp basierend auf Checkboxen (wird für Extra Service genutzt)
function checkWarmUpVisibility() {
    const typeId = parseInt(modalElement.querySelector('#newServiceType').value);

    // Wenn Concert (9), ist WarmUp IMMER an -> Funktion abbrechen
    if (typeId === 9) {
        modalElement.querySelector('#warmUpGroup').classList.remove('hidden');
        return;
    }

    const withChoir = modalElement.querySelector('#chkWithChoir').checked;

    const warmUpGroup = modalElement.querySelector('#warmUpGroup');
    const configGroup = modalElement.querySelector('#configGroup');

    if (!configGroup.classList.contains('hidden') && withChoir) {
        warmUpGroup.classList.remove('hidden');
    } else {
        warmUpGroup.classList.add('hidden');
        warmUpCtrl?.setValue(null);
    }
}

// Prüft Choir-Dropdown Sichtbarkeit basierend auf Checkboxen
function checkChoirVisibility() {
    const withChoir = modalElement.querySelector('#chkWithChoir').checked;

    const choirGroup = modalElement.querySelector('#choirGroup');
    const configGroup = modalElement.querySelector('#configGroup');

    if (!configGroup.classList.contains('hidden') && withChoir) {
        choirGroup.classList.remove('hidden');
    } else {
        choirGroup.classList.add('hidden');
        resetChoirSelection();
    }
}

// Befüllt das Choir Multiselect Dropdown
function populateChoirDropdown() {
    const dropdown = document.querySelector('#newServiceChoirMsDropdown');
    if (!dropdown) return;
    dropdown.innerHTML = '';
    for (const choir of choirsData) {
        const choirId = String(choir.id || choir.ChoirsID || choir.ChoirID);
        const name = choir.Name || choir.fields?.Name || 'Unknown';
        const color = choir.Color || choir.fields?.Color || '#6366f1';

        const item = document.createElement('label');
        item.className = 'choir-ms-item';

        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.dataset.choirId = choirId;

        const dot = document.createElement('span');
        dot.className = 'choir-ms-dot';
        dot.style.background = color;

        const nameSpan = document.createElement('span');
        nameSpan.className = 'choir-ms-name';
        nameSpan.textContent = name;

        item.append(cb, dot, nameSpan);
        dropdown.appendChild(item);

        cb.onchange = () => updateNewServiceChoirDisplay();
    }

    // Dropdown bleibt im Modal; das Modal ist transform-frei (siehe CSS), daher schwebt das
    // position:fixed-Dropdown korrekt über dem Modal, ohne vom Overflow geclippt zu werden.
    const trigger = modalElement.querySelector('#newServiceChoirMsTrigger');

    const positionChoirDropdown = () => {
        if (!trigger) return;
        const r = trigger.getBoundingClientRect();
        const below = window.innerHeight - r.bottom - 8;
        const above = r.top - 8;
        const openUp = below < 180 && above > below;
        dropdown.style.left = `${r.left}px`;
        dropdown.style.width = `${r.width}px`;
        dropdown.style.maxHeight = `${Math.max(140, Math.min(240, openUp ? above : below))}px`;
        if (openUp) {
            dropdown.style.top = 'auto';
            dropdown.style.bottom = `${window.innerHeight - r.top + 4}px`;
        } else {
            dropdown.style.bottom = 'auto';
            dropdown.style.top = `${r.bottom + 4}px`;
        }
    };
    const onChoirReposition = () => { if (dropdown.classList.contains('open')) positionChoirDropdown(); };

    // Toggle dropdown
    if (trigger) {
        trigger.onclick = (e) => {
            e.stopPropagation();
            const willOpen = !dropdown.classList.contains('open');
            dropdown.classList.toggle('open', willOpen);
            if (willOpen) positionChoirDropdown();
        };
    }

    // Reposition bei Scroll/Resize (einmalig binden)
    if (!dropdown.__choirRepositionBound) {
        window.addEventListener('scroll', onChoirReposition, true);
        window.addEventListener('resize', onChoirReposition);
        dropdown.__choirRepositionBound = true;
    }

    // Close on outside click (Trigger + Dropdown sind erlaubt)
    if (!dropdown.__choirOutsideBound) {
        document.addEventListener('click', (e) => {
            if (!e.target.closest('#newServiceChoirMs') && !e.target.closest('#newServiceChoirMsDropdown')) {
                dropdown.classList.remove('open');
            }
        });
        dropdown.__choirOutsideBound = true;
    }
}

function getSelectedNewServiceChoirIds() {
    return Array.from(document.querySelectorAll('#newServiceChoirMsDropdown input:checked'))
        .map(cb => cb.dataset.choirId);
}

function updateNewServiceChoirDisplay() {
    const ids = getSelectedNewServiceChoirIds();
    const textEl = modalElement.querySelector('#newServiceChoirMsTrigger .choir-ms-text');
    if (!textEl) return;
    if (ids.length === 0) {
        textEl.textContent = '– Select Choir(s) –';
    } else {
        const names = ids.map(id => {
            const choir = choirsData.find(c => String(c.id || c.ChoirsID || c.ChoirID) === id);
            return choir?.Name || choir?.fields?.Name || '?';
        });
        textEl.textContent = names.join(', ');
    }
}

function resetChoirSelection() {
    document.querySelectorAll('#newServiceChoirMsDropdown input[type="checkbox"]').forEach(cb => {
        cb.checked = false;
    });
    updateNewServiceChoirDisplay();
}

/**
 * Auto-Erkennung: Sucht einen Chor basierend auf Wochentag und Uhrzeit
 */
function autoDetectChoir() {
    const dateVal = dateCtrl?.getValue();
    const timeVal = timeCtrl?.getValue();

    if (!dateVal || !timeVal || !choirsData.length) return;

    // Wochentag ermitteln (0 = Sonntag, 6 = Samstag)
    const day = parseDay(dateVal);
    if (!day) return;
    const dayOfWeek = weekdayOf(day);

    // Alle passenden Choirs finden (Frequency-aware)
    const inputTime = timeVal.substring(0, 5);
    const allMatching = choirsData.filter(choir => {
        const serviceType = choir.ServiceType || choir.fields?.ServiceType;
        const serviceDay = choir.ServiceDay ?? choir.fields?.ServiceDay;
        const serviceTime = choir.ServiceTime || choir.fields?.ServiceTime;

        if (serviceType !== 'weekly') return false;
        if (serviceDay === null || serviceDay === '' || serviceDay === undefined) return false;
        if (parseInt(serviceDay) !== dayOfWeek) return false;

        const choirTime = (serviceTime || '').substring(0, 5);
        return choirTime === inputTime;
    });

    // N-ten Wochentag im Monat berechnen
    const dayOfMonth = dayParts(day).date;
    const weekIndex = Math.floor((dayOfMonth - 1) / 7) + 1;

    // Spezifischer Frequency-Choir hat Vorrang vor "weekly" (leer)
    let matchingChoir = allMatching.find(c => {
        const freq = c.ServiceFrequency || c.fields?.ServiceFrequency;
        return freq === String(weekIndex);
    });
    if (!matchingChoir) {
        matchingChoir = allMatching.find(c => {
            const freq = c.ServiceFrequency || c.fields?.ServiceFrequency;
            return !freq;
        });
    }

    if (matchingChoir) {
        const choirId = String(matchingChoir.id || matchingChoir.ChoirsID || matchingChoir.ChoirID);
        const choirName = matchingChoir.Name || matchingChoir.fields?.Name || 'Choir';

        // With Choir automatisch aktivieren
        modalElement.querySelector('#chkWithChoir').checked = true;

        // Choir-Dropdown sichtbar machen und Wert setzen
        checkWarmUpVisibility();
        checkChoirVisibility();

        const cb = document.querySelector(`#newServiceChoirMsDropdown input[data-choir-id="${choirId}"]`);
        if (cb && !cb.checked) {
            cb.checked = true;
            updateNewServiceChoirDisplay();
        }

        logger.info(`AutoDetect: Found matching choir "${choirName}" (freq=${matchingChoir.ServiceFrequency || matchingChoir.fields?.ServiceFrequency || 'weekly'}) for ${dayOfWeek}/${timeVal}`);
    }
}

// Chor „Section Leaders" über den Namen suchen (gleiche Konvention wie warmup-rules.js —
// die Choir-ID ist nicht fest verdrahtet).
function findSectionLeaderChoirId() {
    const norm = (s) => String(s || '').trim().toLowerCase();
    const target = norm(CHOIR_NAME_SECTION_LEADERS);
    const c = choirsData.find(ch => norm(ch.Name || ch.fields?.Name) === target);
    return c ? String(c.id || c.ChoirsID || c.ChoirID) : null;
}

/**
 * Typ 6 („Section Leader Rehearsal") sagt bereits, wer probt → Chor entsprechend vorbelegen.
 *
 * Nötig, weil „Section Leaders" keinen festen Probentag hat (RehearsalType 'ondemand',
 * RehearsalDay leer) und darum von autoDetectRehearsalChoir() nie gefunden wird. Ohne
 * ServiceChoirs-Eintrag sehen die Section Leaders ihre eigene Probe in der Services-Liste
 * NICHT — isServiceRelevantForUser() filtert Nicht-Admins ausschließlich über choirIds.
 * Das Feld bleibt bedienbar: eine SL-Probe darf zusätzliche Gruppen (z. B. Schola) haben.
 */
function applyRehearsalTypeDefaults() {
    const typeId = parseInt(modalElement?.querySelector('#newServiceType')?.value);
    if (typeId !== SECTION_LEADER_REHEARSAL_TYPE) return;

    const choirId = findSectionLeaderChoirId();
    if (!choirId) {
        logger.warn(`AddServiceModal: Choir "${CHOIR_NAME_SECTION_LEADERS}" not found — SL rehearsal stays unassigned`);
        return;
    }
    const cb = document.querySelector(`#newServiceChoirMsDropdown input[data-choir-id="${choirId}"]`);
    if (cb && !cb.checked) {
        cb.checked = true;
        updateNewServiceChoirDisplay();
    }
}

/**
 * Auto-Erkennung für Typ 5/6: Sucht Choir basierend auf RehearsalDay + RehearsalTime
 */
function autoDetectRehearsalChoir() {
    const dateVal = dateCtrl?.getValue();
    const timeVal = timeCtrl?.getValue();

    // Ohne Datum/Zeit gibt es nichts zu matchen — die Typ-Vorbelegung gilt trotzdem.
    if (!dateVal || !timeVal || !choirsData.length) { applyRehearsalTypeDefaults(); return; }

    // Alle Choir-Checkboxen erst zurücksetzen
    resetChoirSelection();

    const day = parseDay(dateVal);
    if (!day) return;
    const dayOfWeek = weekdayOf(day);
    const inputTime = timeVal.substring(0, 5);

    // Suche nach Choirs deren RehearsalDay + RehearsalTime passen
    const matching = choirsData.filter(choir => {
        const rehearsalType = choir.RehearsalType || choir.fields?.RehearsalType;
        const rehearsalDay = choir.RehearsalDay ?? choir.fields?.RehearsalDay;
        const rehearsalTime = choir.RehearsalTime || choir.fields?.RehearsalTime;

        if (rehearsalType !== 'weekly') return false;
        if (rehearsalDay === null || rehearsalDay === '' || rehearsalDay === undefined) return false;
        if (parseInt(rehearsalDay) !== dayOfWeek) return false;

        const choirTime = (rehearsalTime || '').substring(0, 5);
        return choirTime === inputTime;
    });

    for (const choir of matching) {
        const choirId = String(choir.id || choir.ChoirsID || choir.ChoirID);
        const cb = document.querySelector(`#newServiceChoirMsDropdown input[data-choir-id="${choirId}"]`);
        if (cb && !cb.checked) {
            cb.checked = true;
        }
    }
    updateNewServiceChoirDisplay();
    applyRehearsalTypeDefaults();   // nach dem Reset — sonst wäre die SL-Vorbelegung wieder weg

    if (matching.length > 0) {
        logger.info(`AutoDetectRehearsal: Found ${matching.length} matching choir(s) for ${dayOfWeek}/${timeVal}`);
    }
}

async function fetchOrdoPreview() {
    if (!modalElement) return;

    const typeId = parseInt(modalElement.querySelector('#newServiceType')?.value);
    const dateVal = dateCtrl?.getValue();
    const previewGroup = modalElement.querySelector('#ordoPreviewGroup');
    const feastEl = modalElement.querySelector('#ordoPreviewFeast');
    const readingsEl = modalElement.querySelector('#ordoPreviewReadings');

    // Nur für Service-Typen (Messen), nicht für Proben/Sonderdienste
    const isServiceType = typeId > 0 && getTypeCategory(typeId) === 'service';

    if (!isServiceType || !dateVal) {
        pendingOrdoData = null;
        if (previewGroup) previewGroup.classList.add('hidden');
        return;
    }

    try {
        const ordo = await PlanGenerator.fetchAndProcessOrdo(dateVal);
        pendingOrdoData = ordo;

        if (feastEl) feastEl.textContent = ordo.Feast || '';

        const readings = [ordo['Lesung 1'], ordo['Lesung 2'], ordo.Psalm]
            .filter(Boolean).join(' · ');
        if (readingsEl) readingsEl.textContent = readings || '';

        if (previewGroup) previewGroup.classList.remove('hidden');
    } catch (e) {
        pendingOrdoData = null;
        if (previewGroup) previewGroup.classList.add('hidden');
    }
}

export async function showAddServiceModal(serviceTypes, defaultDate = null) {
    await ensureStylesLoaded();
    serviceTypesRef = serviceTypes || [];

    // Choirs laden für Auto-Erkennung
    try {
        choirsData = await dataService.load('Choirs') || [];
        populateChoirDropdown();
    } catch (e) {
        logger.warn('Could not load Choirs for auto-detection', e);
        choirsData = [];
    }

    pendingOrdoData = null;
    modalElement.querySelector('#ordoPreviewGroup')?.classList.add('hidden');

    // Vorbelegung: betrachteter Monat (vom Aufrufer übergeben), sonst heute. So startet der
    // Kalender im gerade angezeigten Monat statt immer im aktuellen → keine Extra-Klicks.
    const presetDate = (typeof defaultDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(defaultDate))
        ? defaultDate
        : parishToday();
    dateCtrl?.setValue(presetDate);
    timeCtrl?.setValue('10:00');
    warmUpCtrl?.setValue(null);
    modalElement.querySelector('#newServiceNotes').value = '';

    // Choir-Auswahl zurücksetzen
    resetChoirSelection();

    // Checkboxen resetten
    modalElement.querySelectorAll('input[type="checkbox"]').forEach(cb => cb.checked = false);

    // Choir-Gruppe initial verstecken
    modalElement.querySelector('#choirGroup').classList.add('hidden');

    // Typen füllen (alle anzeigen)
    const typeSelect = modalElement.querySelector('#newServiceType');
    const filteredTypes = serviceTypesRef;

    typeSelect.innerHTML = '<option value="">– Select Type –</option>' +
        filteredTypes.map(t => `<option value="${t.ServiceTypesID}">${t.Service}</option>`).join('');

    // Initiale UI Logik anwenden
    // Timeout ist wichtig, damit DOM Update fertig ist
    setTimeout(() => {
        typeSelect.dispatchEvent(new Event('change'));
        autoDetectChoir();
        fetchOrdoPreview();
    }, 0);

    modalManager.open(modalElement, { closeOnBackdrop: false, closeOnEsc: true });
}

function close() {
    // Dropdown liegt an <body> — beim Schließen mit einklappen, sonst bleibt es schwebend offen.
    document.querySelector('#newServiceChoirMsDropdown')?.classList.remove('open');
    if (modalElement) modalManager.close(modalElement);
}

async function handleSave() {
    const btn = modalElement.querySelector('#btnSaveService');
    const originalText = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Saving...';

    try {
        const datum = dateCtrl?.getValue();
        const uhrzeit = timeCtrl?.getValue();
        const typeSelect = modalElement.querySelector('#newServiceType');
        const typCode = parseInt(typeSelect.value);

        if (!datum) throw new Error('Date is missing or invalid (use MM/DD/YYYY).');
        if (!uhrzeit) throw new Error('Time is missing or invalid (use 12:30 PM or 14:30).');
        if (!typCode) throw new Error('Type is required.');

        const typeText = typeSelect.options[typeSelect.selectedIndex].text;

        // WarmUp nur übernehmen, wenn sichtbar
        let warmUpVal = null;
        if (!modalElement.querySelector('#warmUpGroup').classList.contains('hidden')) {
            warmUpVal = warmUpCtrl?.getValue() || null;
        }

        // Checkboxen nur übernehmen, wenn Config sichtbar
        const configVisible = !modalElement.querySelector('#configGroup').classList.contains('hidden');
        
        // Choir: IDs aus Multiselect sammeln
        const choirVisible = !modalElement.querySelector('#choirGroup').classList.contains('hidden');
        const selectedChoirIds = choirVisible ? getSelectedNewServiceChoirIds() : [];

        // Ordo-Feast überschreibt den generischen Typ-Namen wenn verfügbar
        const ordoFeast = pendingOrdoData?.Feast || '';
        let feastValue = ordoFeast || typeText;
        // School Mass (Typ 10): Feast immer als "School Mass (...)" wrappen (wie im PlanGenerator)
        if (typCode === 10) {
            feastValue = ordoFeast ? `${SCHOOL_MASS_TITLE} (${ordoFeast})` : SCHOOL_MASS_TITLE;
        }

        const fields = {
            Datum: datum,
            Uhrzeit: uhrzeit,
            Auswahl: typCode,
            Feast: feastValue,
            WarmUp: warmUpVal,
            Bemerkung: modalElement.querySelector('#newServiceNotes').value,

            // Wenn Config versteckt ist, senden wir "false" für alles
            WithChoir: configVisible ? modalElement.querySelector('#chkWithChoir').checked : false,
            NoRehearsal: configVisible ? modalElement.querySelector('#chkNoRehearsal').checked : false,

            // Ordo-Daten aus LiturgicalCalendar (leer wenn kein Service-Typ)
            ...(pendingOrdoData ? {
                Farbe: pendingOrdoData.Farbe || '',
                Rang: pendingOrdoData.Rang || '',
                Jahreskreis: pendingOrdoData.Jahreskreis || '',
                'Lesung 1': pendingOrdoData['Lesung 1'] || '',
                'Lesung 2': pendingOrdoData['Lesung 2'] || '',
                Evangelium: pendingOrdoData.Evangelium || '',
                Psalm: pendingOrdoData.Psalm || ''
            } : {})
        };

        // Chorprobe: Ende aus der Standard-Dauer des (ersten) gewählten Chors (Choirs → Edit → Length)
        if (typCode === 5 && uhrzeit && selectedChoirIds.length) {
            const choir = choirsData.find(c => selectedChoirIds.some(id => String(id) === String(c.id || c.ChoirsID || c.ChoirID))
                && Number(c.RehearsalDuration ?? c.fields?.RehearsalDuration) > 0);
            if (choir) {
                const dur = Number(choir.RehearsalDuration ?? choir.fields?.RehearsalDuration);
                const m = (parseInt(uhrzeit.slice(0, 2)) * 60 + parseInt(uhrzeit.slice(3, 5)) + dur) % 1440;
                fields.EndTime = `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}:00`;
            }
        }

        // Standard-Besetzung des Service-Typs (Settings → Service Types), z. B. Taufe → Organist
        const typeRec = serviceTypesRef.find(t => Number(t.ServiceTypesID || t.id) === typCode);
        if (Number(typeRec?.DefaultCantorID) > 0) fields.BenutzerID = Number(typeRec.DefaultCantorID);
        if (Number(typeRec?.DefaultOrganistID) > 0) fields.OrganistID = Number(typeRec.DefaultOrganistID);

        const payload = { fields: fields };

        logger.info('🚀 Sending data to Ninox...', payload);

        // API Call
        const response = await fetch('/api/db-proxy.php?table=Dienste', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });

        if (!response.ok) throw new Error(`Server Error: ${response.status}`);

        let serverResponse = await response.json();
        
        let realId = null;
        if (serverResponse.data && serverResponse.data.id) realId = serverResponse.data.id;
        else if (serverResponse.id) realId = serverResponse.id;
        else if (Array.isArray(serverResponse) && serverResponse[0] && serverResponse[0].id) realId = serverResponse[0].id;
        
        // WICHTIG: Wenn keine echte ID zurückkommt, müssen wir neu laden
        if (!realId) {
            logger.warn('AddServiceModal: No ID returned from server, forcing full reload');
            notify.success('Service created successfully!');
            close();
            
            // Force full reload um echte ID zu bekommen
            if (window.rerenderKantoren) {
                window.rerenderKantoren(null); // null = full reload
            } else {
                location.reload();
            }
            return;
        }
        
        const finalId = String(realId);

        // Junction-Records für Choirs erstellen
        if (selectedChoirIds.length > 0) {
            for (const cid of selectedChoirIds) {
                try {
                    await dataService.create('ServiceChoirs', {
                        DiensteID: Number(finalId),
                        ChoirID: Number(cid)
                    });
                } catch (e) {
                    logger.warn(`AddServiceModal: ServiceChoir create failed for ${finalId}/${cid}`, e);
                }
            }
        }

        const optimisticRecord = {
            id: finalId, 
            DiensteID: finalId, 
            fields: { ...fields, DiensteID: finalId },
            ...fields 
        };

        // Cache aktualisieren (RAM + IndexedDB) — der frühere direkte localStorage-Write
        // wird seit der IDB-Migration von niemandem mehr gelesen.
        try {
            dataService.addLocalRecord('Dienste', optimisticRecord);
        } catch (e) {
            logger.warn('AddServiceModal: Could not update dataService cache', e);
        }

        notify.success('Service created successfully!');
        close();
        
        if (window.rerenderKantoren) {
            window.rerenderKantoren(optimisticRecord); 
        } else {
            location.reload(); 
        }

    } catch (error) {
        logger.error('Create Service failed', error);
        notify.error(error.message);
    } finally {
        btn.disabled = false;
        btn.textContent = originalText;
    }
}