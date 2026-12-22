import { notify } from '/src/core/notifications.js';
import { logger } from '/src/core/logger.js';
import { modalManager } from '/src/components/modal-manager.js';
import { parishToday, nextWeekday } from '/src/core/parish-time.js';
import { dataService } from '/src/core/data-service.js';
import { SCHOOL_MASS_TITLE } from '/src/core/service-types.js';
import { attachUsDateInput, attachUsTimeInput } from '/src/core/us-datetime.js';

let modalElement = null;
let dateCtrl = null;
let timeCtrl = null;

function ensureStylesLoaded() {
    return new Promise((resolve) => {
        if (document.getElementById('add-service-modal-css')) {
            ensureModalElement();
            resolve();
            return;
        }
        const head = document.getElementsByTagName('head')[0];
        const link = document.createElement('link');
        link.id = 'add-service-modal-css';
        link.rel = 'stylesheet';
        link.href = '/modale/styles/add-service-modal.css';
        // Erst öffnen, wenn das Stylesheet wirklich geladen ist — sonst zeigt der
        // erste Aufruf nur den grauen Backdrop ohne gestyltes Modal.
        const done = () => { ensureModalElement(); resolve(); };
        link.onload = done;
        link.onerror = done;
        head.appendChild(link);
    });
}

function ensureModalElement() {
    if (document.getElementById('add-school-service-modal')) {
        modalElement = document.getElementById('add-school-service-modal');
        return;
    }

    const html = `
    <div id="add-school-service-modal" class="add-service-dialog">
        <div class="modal-content">
            <div class="modal-header">
                <h2>🏫 Add School Mass</h2>
                <button class="close-btn" data-action="close">×</button>
            </div>
            <div class="modal-body">
                <div class="form-row">
                    <div class="form-group">
                        <label>Date *</label>
                        <input type="text" id="schoolServiceDate" class="form-control">
                    </div>
                    <div class="form-group">
                        <label>Time *</label>
                        <input type="text" id="schoolServiceTime" class="form-control">
                    </div>
                </div>
                <div class="form-group">
                    <label>Notes</label>
                    <textarea id="schoolServiceNotes" class="form-control" style="height: auto; min-height: 100px;" rows="3"></textarea>
                </div>
            </div>
            <div class="modal-footer">
                <button class="btn ghost" data-action="close">Cancel</button>
                <button id="btnSaveSchoolService" class="btn primary">Create School Mass</button>
            </div>
        </div>
    </div>`;

    document.body.insertAdjacentHTML('beforeend', html);
    modalElement = document.getElementById('add-school-service-modal');
    modalElement.querySelectorAll('[data-action="close"]').forEach(btn => btn.addEventListener('click', close));
    modalElement.querySelector('#btnSaveSchoolService').addEventListener('click', handleSave);

    dateCtrl = attachUsDateInput(modalElement.querySelector('#schoolServiceDate'));
    timeCtrl = attachUsTimeInput(modalElement.querySelector('#schoolServiceTime'));
}

export async function showAddSchoolServiceModal() {
    await ensureStylesLoaded();
    // Der nächste Freitag nach heute (Pfarrei)
    dateCtrl?.setValue(nextWeekday(parishToday(), 5, { strict: true }));
    timeCtrl?.setValue('08:15');
    modalElement.querySelector('#schoolServiceNotes').value = '';
    modalManager.open(modalElement, { closeOnBackdrop: false, closeOnEsc: true });
}

function close() {
    if (modalElement) modalManager.close(modalElement);
}

async function handleSave() {
    const btn = modalElement.querySelector('#btnSaveSchoolService');
    const originalText = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Saving...';

    try {
        const datum = dateCtrl?.getValue();
        let uhrzeit = timeCtrl?.getValue();
        if (!datum) throw new Error('Date is missing or invalid (use MM/DD/YYYY).');
        if (!uhrzeit) throw new Error('Time is missing or invalid (use 8:15 AM).');
        if (uhrzeit.length === 5) uhrzeit += ':00';

        const fields = {
            Datum: datum,
            Uhrzeit: uhrzeit,
            Bemerkung: modalElement.querySelector('#schoolServiceNotes').value,
            Auswahl: 10, 
            Feast: SCHOOL_MASS_TITLE
        };

        const response = await fetch('/api/db-proxy.php?table=Dienste', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ fields })
        });

        if (!response.ok) throw new Error(`Server Error: ${response.status}`);

        const serverResponse = await response.json();
        const realId = serverResponse.id || serverResponse.data?.id || (Array.isArray(serverResponse) ? serverResponse[0]?.id : null);
        
        if (!realId) throw new Error("Server did not return a valid ID");

        // WICHTIG: Felder für den Cache mappen
        const finalRecord = {
            id: String(realId), 
            DiensteID: String(realId), 
            fields: fields // Ninox-Struktur beibehalten
        };

        // Cache-Update (RAM + IndexedDB via dataService)
        dataService.addLocalRecord('Dienste', finalRecord);

        notify.success('School Mass created!');
        close();
        
        if (window.rerenderSchoolservice) {
            window.rerenderSchoolservice(finalRecord);
        }

    } catch (error) {
        logger.error('Create School Mass failed', error);
        notify.error(error.message);
    } finally {
        btn.disabled = false;
        btn.textContent = originalText;
    }
}