/**
 * /modules/Settings/Settings.js
 * Settings-Shell: Navigation (Übersicht + Gruppen + Seiten), Deep-Link #/Settings/<key>
 * (src/core/router.js; das ältere #settings/<key> gilt weiter), gemeinsames Modal
 * (showModal/hideModal) für alle Settings-Seiten.
 *
 * Hinweis zur Modul-Instanz: app.js lädt diese Datei als Settings.js?v=…, die Seiten
 * importieren sie ohne Query (./Settings.js) — das sind ZWEI Modul-Instanzen. showModal/
 * hideModal arbeiten deshalb nur mit dem DOM, nie mit Modul-State aus init().
 */

import { notify } from '/src/core/notifications.js';
import { logger } from '/src/core/logger.js';
import { modalManager } from '/src/components/modal-manager.js';
import { eventBus, EVENTS } from '/src/core/event-bus.js';
import { router } from '/src/core/router.js';
import { help } from '/src/core/help-tab.js';

import { initHome } from './SettingsHome.js';
import { SETTINGS_GROUPS } from './settings-pages.js';
import { initGeneral } from './SettingsGeneral.js';
import { initUsers } from './SettingsUsers.js';
import { initEmailTemplates } from './SettingsEmailTemplates.js';
import { initMail } from './SettingsMail.js';
import { initAutomation } from './SettingsAutomation.js';
import { initServiceTypes } from './SettingsServiceTypes.js';
import { initServiceTemplates } from './SettingsServiceTemplates.js';
import { initVerse } from './SettingsVerse.js';
import { initArchiveTypes } from './SettingsArchiveTypes.js';
import { initHymnals } from './SettingsHymnals.js';
import { initModalBuilder } from './SettingsModalBuilder.js';
import { initTimesheets } from './SettingsTimesheets.js';
import { initAccounts } from './SettingsAccounts.js';

const LAST_TAB_KEY = 'settings_last_tab';

const PAGE_INIT = {
    home: initHome,
    general: initGeneral,
    users: initUsers,
    emails: initEmailTemplates,
    mail: initMail,
    automation: initAutomation,
    timesheets: initTimesheets,
    accounts: initAccounts,
    servicetypes: initServiceTypes,
    servicetemplates: initServiceTemplates,
    verse: initVerse,
    archivetypes: initArchiveTypes,
    hymnals: initHymnals,
    modalbuilder: initModalBuilder,
};

// Seite → Gruppe (aus dem gemeinsamen Katalog)
const PAGE_GROUP = { home: 'home' };
for (const g of SETTINGS_GROUPS) for (const p of g.pages) PAGE_GROUP[p.key] = g.key;

let initRun = 0;       // Laufnummer von init() — ein älterer Lauf rendert nicht mehr
let pageRun = 0;       // Laufnummer von loadTab() — nur der letzte Seitenwechsel meldet Fehler
let currentTab = null;
let globalBound = false;
const lastPageInGroup = {};   // Gruppe → zuletzt geöffnete Seite (für Klick auf die Gruppe)

function isValidTab(key) {
    return Object.prototype.hasOwnProperty.call(PAGE_INIT, key);
}

function tabFromRoute(route) {
    const key = String(route?.path?.[0] || '').toLowerCase();
    return isValidTab(key) ? key : null;
}

function readLastTab() {
    try {
        const key = localStorage.getItem(LAST_TAB_KEY);
        return isValidTab(key) ? key : 'home';   // alte Keys (hymnals, reports …) → Übersicht
    } catch { return 'home'; }
}

function writeLastTab(key) {
    try { localStorage.setItem(LAST_TAB_KEY, key); } catch { /* privater Modus */ }
}

function getRoot() {
    return document.getElementById('settings-module');
}

export default async function init(route) {
    const run = ++initRun;
    const root = getRoot();
    if (!root) return;

    bindGlobalOnce();

    // Navigation: Delegation am Modul-Element. Das Element wird bei jedem Besuch neu gebaut;
    // der Merker verhindert doppelte Listener, falls init() zweimal auf demselben DOM läuft.
    if (!root.dataset.navBound) {
        root.dataset.navBound = '1';
        root.addEventListener('click', (e) => {
            const tabBtn = e.target.closest('.settings-tab[data-tab]');
            if (tabBtn && root.contains(tabBtn)) { loadTab(tabBtn.dataset.tab); return; }
            const groupBtn = e.target.closest('.settings-group[data-group]');
            if (groupBtn && root.contains(groupBtn)) openGroup(groupBtn.dataset.group);
        });
        // Übersicht/Seiten fordern einen Wechsel per Event an (keine Modul-Kopplung):
        // el.dispatchEvent(new CustomEvent('settings-navigate', { bubbles: true, detail: { key } }))
        root.addEventListener('settings-navigate', (e) => {
            const key = e.detail?.key;
            if (key) loadTab(key);
        });
    }

    if (run !== initRun) return;
    await loadTab(tabFromRoute(route) || readLastTab());
}

/** Back/Forward or a pasted link while Settings is open (app.js). */
export function applyRoute(route) {
    const key = tabFromRoute(route) || 'home';
    if (key !== currentTab) return loadTab(key);
}

// document/window-Listener genau einmal pro Modul-Instanz
function bindGlobalOnce() {
    if (globalBound) return;
    globalBound = true;

    eventBus.on(EVENTS.TAB_CHANGED, (data) => {
        if (data?.tab !== 'Settings') currentTab = null;
    });
}

// Gruppe öffnen: zuletzt benutzte Seite der Gruppe, sonst die erste
function openGroup(groupKey) {
    if (groupKey === 'home') { loadTab('home'); return; }
    const group = SETTINGS_GROUPS.find(g => g.key === groupKey);
    if (!group || !group.pages.length) return;
    if (PAGE_GROUP[currentTab] === groupKey) return;
    const last = lastPageInGroup[groupKey];
    const target = group.pages.some(p => p.key === last) ? last : group.pages[0].key;
    loadTab(target);
}

function syncNav(root, tabName) {
    const groupKey = PAGE_GROUP[tabName] || 'home';

    root.querySelectorAll('.settings-group').forEach(btn => {
        const active = btn.dataset.group === groupKey;
        btn.classList.toggle('is-active', active);
        if (active) btn.setAttribute('aria-current', 'true'); else btn.removeAttribute('aria-current');
    });
    root.querySelectorAll('.settings-pagenav').forEach(nav => {
        nav.hidden = nav.dataset.group !== groupKey;
    });
    root.querySelectorAll('.settings-tab').forEach(btn => {
        const active = btn.dataset.tab === tabName;
        btn.classList.toggle('is-active', active);
        if (active) btn.setAttribute('aria-current', 'page'); else btn.removeAttribute('aria-current');
    });
    root.querySelectorAll('.settings-panel').forEach(p => {
        p.hidden = p.id !== `settings-panel-${tabName}`;
    });
}

async function loadTab(tabName) {
    const root = getRoot();
    if (!root) return;
    if (!isValidTab(tabName)) tabName = 'home';

    const panel = root.querySelector(`#settings-panel-${tabName}`);
    if (!panel) return;

    const run = ++pageRun;
    currentTab = tabName;
    lastPageInGroup[PAGE_GROUP[tabName]] = tabName;
    writeLastTab(tabName);
    syncNav(root, tabName);
    router.setPath('Settings', [tabName]);
    help.setView('Settings', tabName === 'home' ? '' : tabName);
    window.scrollTo(0, 0);

    panel.innerHTML = '<div class="settings-loading">Loading…</div>';

    try {
        await PAGE_INIT[tabName](panel);
    } catch (error) {
        logger.error(`[Settings] Failed to load ${tabName}:`, error);
        if (run !== pageRun || !panel.isConnected) return;
        panel.innerHTML = `
            <div class="settings-error" role="alert">
                <strong>This page could not be loaded.</strong>
                <span>Please reload and try again.</span>
            </div>`;
    }
}

// ============================================================
// GEMEINSAMES MODAL
// showModal(title, bodyHtml, onSave, { wide, saveLabel })
//  - onSave() → false: Modal bleibt offen (Meldung hat die Seite schon gezeigt)
//  - Fehler mit err.userFacing → err.message, sonst generische Meldung
//  - schließt nur über X, Cancel oder ESC (kein Klick auf den Hintergrund)
// ============================================================

function getModal() {
    return document.getElementById('settingsModal');
}

// X/Cancel pro Modal-Element einmal binden (Element ist bei jedem Settings-Besuch neu)
function bindModalChrome(modal) {
    if (modal.dataset.chromeBound) return;
    modal.dataset.chromeBound = '1';
    const close = () => modalManager.close(modal);
    modal.querySelector('.modal-close')?.addEventListener('click', close);
    modal.querySelector('#modalCancel')?.addEventListener('click', close);
}

export function showModal(title, bodyHtml, onSave, { wide = false, saveLabel = 'Save' } = {}) {
    const modal = getModal();
    if (!modal) {
        logger.error('[Settings] showModal: #settingsModal not found');
        return;
    }
    bindModalChrome(modal);

    modal.querySelector('#modalTitle').textContent = title;
    modal.querySelector('.modal-container')?.classList.toggle('settings-modal-wide', !!wide);
    modal.querySelector('#modalBody').innerHTML = bodyHtml;

    // Save-Button ersetzen → keine Listener aus einem früheren Aufruf
    const oldSave = modal.querySelector('#modalSave');
    const saveBtn = oldSave.cloneNode(false);
    saveBtn.textContent = saveLabel;
    saveBtn.disabled = false;
    oldSave.replaceWith(saveBtn);

    saveBtn.addEventListener('click', async () => {
        if (saveBtn.disabled) return;
        saveBtn.disabled = true;
        saveBtn.textContent = 'Saving…';
        let keepOpen = true;
        try {
            const result = typeof onSave === 'function' ? await onSave() : undefined;
            if (result !== false) keepOpen = false;
        } catch (error) {
            logger.error('[Settings] Save failed:', error);
            notify.error(error?.userFacing && error.message ? error.message : 'Could not save. Please try again.');
        }
        if (saveBtn.isConnected) {
            saveBtn.disabled = false;
            saveBtn.textContent = saveLabel;
        }
        if (!keepOpen) modalManager.close(modal);
    });

    modalManager.open(modal, { closeOnEsc: true, closeOnBackdrop: false });

    // Erstes Eingabefeld fokussieren
    setTimeout(() => {
        const first = modal.querySelector(
            '#modalBody input:not([type="hidden"]):not([disabled]), #modalBody select:not([disabled]), #modalBody textarea:not([disabled]), #modalBody [contenteditable="true"]'
        );
        first?.focus();
    }, 60);
}

function hideModal() {
    const modal = getModal();
    if (modal) modalManager.close(modal);
}
