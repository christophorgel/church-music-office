/**
 * /modules/Schoolservice/Schoolservice.js
 * Inklusive "Kantoren"-Loading-Logik & sauberem Cache-Delete
 */

import { dataService } from '/src/core/data-service.js';
import { notify } from '/src/core/notifications.js';
import { logger } from '/src/core/logger.js';
import { modalManager } from '/src/components/modal-manager.js';
import { confirm as confirmDialog } from '/src/core/confirmDialog.js';
import { loadLayout, showFromLayout } from '/src/core/ModalLayoutRenderer.js';
import { showAddSchoolServiceModal } from '/modale/AddSchoolServiceModal.js';
import { SCHOOL_MASS_TITLE } from '/src/core/service-types.js';
import { $, $$, escapeHtml, ymToString } from '/src/core/utils.js';
import { parishNow, formatDay, formatClock, weekdayName } from '/src/core/parish-time.js';
import { router, parseYearMonth } from '/src/core/router.js';

const state = {
    services: [],
    year: parishNow().year,       // the parish's month, not the browser's
    month: parishNow().month
};

// $, $$, escapeHtml imported from utils.js; days and times from parish-time.js

function mapServices(rawServices) {
    return (rawServices || [])
        .map(raw => {
            const r = raw.fields || raw;
            const id = r.DiensteID || r.DienstID || raw.id || r.id;
            const typCode = Number(r.Auswahl || r.typ_code || r.TypCode || 0);
            
            return {
                id: String(id),
                datum: (r.Datum || '').slice(0, 10),
                uhrzeit: (r.Uhrzeit || '').slice(0, 5),
                typCode: typCode,
                feast: r.Feast || SCHOOL_MASS_TITLE,
                bemerkung: r.Bemerkung || ''
            };
        })
        .filter(s => s.typCode === 10);
}

// --- CORE LOGIC ---
// In Schoolservice.js

/** Link: #/Schoolservice/<YYYY-MM>?service=<id>. Without a month the last one looked at stays. */
function readRoute(route) {
    const ym = parseYearMonth(route?.path?.[0]);
    if (ym) { state.year = ym.year; state.month = ym.month; }
}

async function openService(service) {
    const layout = await loadLayout('schoolservice');
    if (layout) await showFromLayout(layout, service);
}

/** ?service=<id>: open that school Mass, on its own month unless the link names one. */
async function openLinkedService(route) {
    const id = route?.params?.service;
    if (!id) return;
    const service = state.services.find(s => String(s.id) === String(id));
    if (!service) {
        notify.warning('The linked service could not be found.');
        router.setParam('service', null);
        return;
    }
    const ym = parseYearMonth(String(service.datum || '').slice(0, 7));
    if (ym && !parseYearMonth(route?.path?.[0]) && (ym.year !== state.year || ym.month !== state.month)) {
        state.year = ym.year;
        state.month = ym.month;
        setupMonthYearOptions();
        render();
    }
    await openService(service);
}

let initRun = 0;   // only the latest init() run opens a linked service

export default async function init(route) {
    const run = ++initRun;
    logger.info('Schoolservice: Initializing...');
    readRoute(route);
    
    // WICHTIG: Falls wir von einem anderen Tab kommen, 
    // stellen wir sicher, dass das Modul unsichtbar startet
    const container = document.getElementById('schoolservice-module');
    if (container) container.style.opacity = '0';

    modalManager.closeAll();
    setupMonthYearPicker();
    setupToolbarButtons();
    
    // Tab-Wechsel-Listener: Versteckt das Modul sofort, wenn man woanders hinklickt
    window.addEventListener('tab:changed', () => {
        if (container) container.style.opacity = '0';
    }, { once: true }); // 'once', damit der Listener sich selbst löscht

    await loadData();
    revealModule();
    // Tab left or reloaded while the data was loading: no dialog on top of another view
    if (run === initRun && $('#schoolservice-module')) await openLinkedService(route);
}

/**
 * Verhindert das "Springen" der Seite beim Laden (wie in Kantoren.js)
 */
function revealModule() {
    const overlay = document.getElementById('module-loading-overlay');
    const container = document.getElementById('schoolservice-module');
    
    // Dies triggert den weichen Einblend-Effekt, nachdem das CSS geladen wurde
    if (container) container.style.opacity = '1';
    
    if (overlay) {
        overlay.style.opacity = '0'; // Startet den Fade-out des Spinners
        setTimeout(() => overlay.remove(), 500);
    }
}

async function loadData() {
    try {
        const services = await dataService.load('Dienste');
        state.services = mapServices(services);
        render();
    } catch (error) {
        logger.error('Schoolservice: Load failed', error);
        notify.error('Failed to load services');
    }
}

function render() {
    const tbody = $('#schoolServicesTable tbody');
    if (!tbody) return;

    const monthStr = ymToString(state.year, state.month);
    router.setPath('Schoolservice', [monthStr]);
    let filtered = state.services.filter(s => s.datum && s.datum.startsWith(monthStr));
    filtered.sort((a, b) => (a.datum + a.uhrzeit).localeCompare(b.datum + b.uhrzeit));

    if (filtered.length === 0) {
        tbody.innerHTML = `<tr><td colspan="6" class="empty-state">No School Masses found for this month.</td></tr>`;
        return;
    }

    tbody.innerHTML = filtered.map(s => `
        <tr data-id="${s.id}">
            <td>${weekdayName(s.datum)}</td>
            <td>${formatDay(s.datum)}</td>
            <td>${formatClock(s.uhrzeit)}</td>
            <td><strong>${escapeHtml(s.feast)}</strong></td>
            <td>${escapeHtml(s.bemerkung) || '–'}</td>
            <td class="actions-cell" style="text-align: right;">
                <button class="btn-icon" data-action="edit" data-id="${s.id}">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
                </button>
                <button class="btn-icon delete-btn" data-action="delete" data-id="${s.id}" style="margin-left: 8px;">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>
                </button>
            </td>
        </tr>`).join('');

    setupTableEventListeners();
}

function setupTableEventListeners() {
    $$('[data-action="edit"]').forEach(btn => {
        btn.addEventListener('click', async () => {
            const service = state.services.find(s => s.id === btn.dataset.id);
            if (service) openService(service);
        });
    });

    $$('[data-action="delete"]').forEach(btn => {
        btn.addEventListener('click', async () => {
            const idToDelete = btn.dataset.id;
            if (!await confirmDialog({ title: 'Delete School Mass', message: 'Are you sure you want to delete this School Mass?', confirmText: 'Delete', danger: true })) return;
            
            try {
                const response = await fetch(`/api/db-proxy.php?table=Dienste&id=${idToDelete}`, { method: 'DELETE' });
                if (!response.ok) throw new Error('Delete failed');

                // Aus dem Cache entfernen (RAM + IndexedDB via dataService)
                const cached = (dataService.get('Dienste') || []).filter(item => String(item.id || item.DiensteID) !== String(idToDelete));
                dataService.setLocalTable('Dienste', cached);

                // Aus lokalem State entfernen und UI updaten
                state.services = state.services.filter(s => s.id !== idToDelete);
                render();
                notify.success('Service deleted from server and cache');
            } catch (e) {
                notify.error('Delete failed');
            }
        });
    });
}

/** Fills both selects for state.year/state.month (the shown year is always among the options). */
function setupMonthYearOptions() {
    const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    $('#monthSelect').innerHTML = months.map((m, i) => `<option value="${i + 1}" ${i + 1 === state.month ? 'selected' : ''}>${m}</option>`).join('');
    const curY = parishNow().year;
    const years = [curY-1, curY, curY+1];
    if (!years.includes(state.year)) years.push(state.year);
    years.sort((a, b) => a - b);
    $('#yearSelect').innerHTML = years.map(y => `<option value="${y}" ${y === state.year ? 'selected' : ''}>${y}</option>`).join('');
}

function setupMonthYearPicker() {
    setupMonthYearOptions();

    $('#monthSelect').addEventListener('change', (e) => { state.month = parseInt(e.target.value); render(); });
    $('#yearSelect').addEventListener('change', (e) => { state.year = parseInt(e.target.value); render(); });
}

function setupToolbarButtons() {
    $('#btnCurrent')?.addEventListener('click', () => {
        const now = parishNow();
        state.year = now.year;
        state.month = now.month;
        $('#monthSelect').value = state.month;
        $('#yearSelect').value = state.year;
        render();
    });

    $('#btnAddSchoolService')?.addEventListener('click', showAddSchoolServiceModal);
}

window.rerenderSchoolservice = (newRecord) => {
    if (newRecord) {
        const mapped = mapServices([newRecord])[0];
        if (mapped) {
            state.services.push(mapped);
            render();
        }
    } else {
        loadData();
    }
};