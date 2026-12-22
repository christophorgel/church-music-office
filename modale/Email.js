/**
 * /modale/Email.js
 */

import { notify } from '/src/core/notifications.js';
import { logger } from '/src/core/logger.js';
import { modalManager } from '/src/components/modal-manager.js';
import { dataService } from '/src/core/data-service.js';
import { normalizeText, escapeHtml } from '/src/core/utils.js';
import { isSectionLeader } from '/src/core/user-roles.js';
import { RECIPIENT_FIELDS, isEmailLike, splitAddresses, fieldEmails, placeRecipient, placeRecipients,
         recipientPayload, sendBlocker } from '/modale/email-recipients.js';

const MAX_UPLOAD_TOTAL = 20 * 1024 * 1024;   // 20 MB Gesamt-Anhang-Limit (Gmail-Praxisgrenze)

let modalElement = null;
let currentPdfBlob = null;
let currentPdfName = '';
let currentWebhookUrl = '';
let currentOptions = null;
// Empfänger je Feld; jede Adresse steht nur in EINEM Feld (Regeln: email-recipients.js)
let recipients = { to: [], cc: [], bcc: [] };
const blurTimers = {};      // je Feld: Timer, der nach dem Verlassen den getippten Rest übernimmt
let userAttachments = [];   // [{ data:<base64>, name, mime, size }] — manuell hochgeladene Anhänge
let archiveAttachments = [];   // [{ id:Files.id, name, label, work }] — Dateien aus dem Archiv (api/mail-archive.php)

// Autocomplete state
let contactsCache = null;
let contactsLoading = false;
let acField = 'to';        // Feld, dessen Vorschläge gerade offen sind
let acActiveIndex = -1;
let acItems = [];

function ensureStylesLoaded() {
    return new Promise((resolve) => {
        ensureModalElement();

        let link = document.getElementById('email-modal-css');
        if (link) {
            // Schon einmal geoeffnet: Stylesheet haengt im <head>. Es kann trotzdem
            // noch laden (zweiter Klick direkt hinterher) — dann unten mitwarten.
            if (link.sheet) { resolve(); return; }
        } else {
            const head = document.getElementsByTagName('head')[0];
            link = document.createElement('link');
            link.id = 'email-modal-css';
            link.rel = 'stylesheet';
            link.type = 'text/css';
            const _v = document.querySelector('meta[name="app-version"]')?.content || '';
            link.href = '/modale/styles/email-modal.css' + (_v ? ('?v=' + _v) : '');
            link.media = 'all';
            head.appendChild(link);
        }

        // Auf das 'load' des Stylesheets warten statt auf eine feste Frist. Die alten
        // 50 ms haben beim ERSTEN Oeffnen nach dem Login nicht gereicht: das CSS war
        // noch unterwegs, der Dialog wurde ungestylt oben an der Seite gerendert und
        // war nur zur Haelfte sichtbar. Beim zweiten Oeffnen lag es im Cache — daher
        // sah es nur „nach dem ersten Mal" richtig aus.
        let done = false;
        const finish = () => { if (done) return; done = true; resolve(); };
        link.addEventListener('load', finish, { once: true });
        link.addEventListener('error', finish, { once: true });   // 404 o. ae.: nicht haengenbleiben
        setTimeout(finish, 3000);                                 // Notbremse bei haengender Anfrage
    });
}

function ensureModalElement() {
    if (document.getElementById('email-modal')) {
        modalElement = document.getElementById('email-modal');
        return;
    }

    const html = `
    <div id="email-modal" class="email-modal-dialog">
        <div class="email-content">
            <div class="email-header">
                <h2 id="emailModalTitle">📧 Send Schedule</h2>
                <button class="close-btn" data-action="close">×</button>
            </div>
            <div class="email-body">
                <div class="form-group">
                    <label>Subject</label>
                    <input type="text" id="emailSubject" class="form-control" placeholder="Email Subject">
                </div>

                <div class="form-group recipients-form-group" data-field="to">
                    <div class="recipients-label-row">
                        <label for="emailInput-to">To</label>
                        <span class="recipient-field-toggles">
                            <button type="button" class="recipient-field-toggle" data-show-field="cc">Cc</button>
                            <button type="button" class="recipient-field-toggle" data-show-field="bcc">Bcc</button>
                        </span>
                    </div>
                    <div class="recipients-container">
                        <input type="text" id="emailInput-to" class="recipient-input" placeholder="Add email..." autocomplete="off">
                    </div>
                    <div class="email-autocomplete-dropdown"></div>
                </div>

                <div class="form-group recipients-form-group" data-field="cc" hidden>
                    <label for="emailInput-cc">Cc</label>
                    <div class="recipients-container">
                        <input type="text" id="emailInput-cc" class="recipient-input" placeholder="Add email..." autocomplete="off">
                    </div>
                    <div class="email-autocomplete-dropdown"></div>
                </div>

                <div class="form-group recipients-form-group" data-field="bcc" hidden>
                    <label for="emailInput-bcc">Bcc</label>
                    <div class="recipients-container">
                        <input type="text" id="emailInput-bcc" class="recipient-input" placeholder="Add email..." autocomplete="off">
                    </div>
                    <div class="email-autocomplete-dropdown"></div>
                    <div class="recipients-hint">Bcc addresses are hidden from all other recipients. Leave To empty to send it to yourself.</div>
                </div>

                <div class="form-group editor-wrapper">
                    <label>Message</label>
                    <div class="simple-toolbar">
                        <button type="button" data-cmd="bold" title="Bold"><b>B</b></button>
                        <button type="button" data-cmd="italic" title="Italic"><i>I</i></button>
                        <button type="button" data-cmd="underline" title="Underline"><u>U</u></button>
                        <span class="separator">|</span>
                        <button type="button" data-cmd="insertUnorderedList" title="List">• List</button>
                        <span class="separator">|</span>
                        <button type="button" data-insert="{PracticeTracks}" title="Insert {PracticeTracks}: every recipient gets their own personal practice-page link (choir members only)">🎵 Practice link</button>
                    </div>
                    <div id="simpleEditor" class="simple-editor" contenteditable="true" spellcheck="false"></div>
                </div>

                <!-- Zweite Mail (z.B. Organisten-Paket): sichtbar, abwaehlbar, gemeinsamer Sende-Knopf -->
                <div id="emailSecondary" class="email-secondary" hidden></div>
            </div>
            <div class="email-footer">
                <div class="attachment-zone">
                    <button type="button" id="btnAttachFile" class="btn ghost">📎 Attach file</button>
                    <button type="button" id="btnAttachArchive" class="btn ghost" title="Attach scores, recordings or other files from the music archive">📚 From archive</button>
                    <div id="emailArchivePicker" class="archive-picker" hidden>
                        <input type="search" id="emailArchiveSearch" placeholder="Search the archive — title, composer …" autocomplete="off">
                        <div id="emailArchiveResults" class="archive-results"></div>
                    </div>
                    <input type="file" id="emailFileInput" multiple hidden>
                    <div id="emailAttachmentInfo" class="attachment-info">📎 No attachment</div>
                    <div id="emailUploadList" class="upload-list"></div>
                </div>
                <div style="display:flex; gap:10px;">
                    <button class="btn ghost" data-action="close">Cancel</button>
                    <button id="btnSendEmail" class="btn primary">🚀 Send email</button>
                </div>
            </div>
        </div>
    </div>
    `;

    document.body.insertAdjacentHTML('beforeend', html);
    modalElement = document.getElementById('email-modal');

    modalElement.querySelectorAll('[data-action="close"]').forEach(btn => btn.addEventListener('click', close));
    modalElement.querySelector('#btnSendEmail').addEventListener('click', handleSend);

    // Datei-Anhänge: Upload-Button → versteckter File-Input, Auswahl als Base64 puffern.
    const fileInput = modalElement.querySelector('#emailFileInput');
    modalElement.querySelector('#btnAttachFile').addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', async () => {
        let total = userAttachments.reduce((s, a) => s + a.size, 0);
        for (const file of Array.from(fileInput.files)) {
            if (total + file.size > MAX_UPLOAD_TOTAL) {
                notify.warning(`"${file.name}" skipped — total attachments max. ${Math.round(MAX_UPLOAD_TOTAL / 1024 / 1024)} MB.`);
                continue;
            }
            const data = await blobToBase64(file);
            userAttachments.push({ data, name: file.name, mime: file.type || 'application/octet-stream', size: file.size });
            total += file.size;
        }
        fileInput.value = '';   // erlaubt erneutes Wählen derselben Datei
        renderUploads();
    });
    // Einzelnen Anhang wieder entfernen
    modalElement.querySelector('#emailUploadList').addEventListener('click', (e) => {
        const btn = e.target.closest('.remove-upload');
        if (!btn) return;
        if (btn.dataset.archive) archiveAttachments = archiveAttachments.filter(a => a.id !== Number(btn.dataset.archive));
        else userAttachments.splice(Number(btn.dataset.i), 1);
        renderUploads();
        renderArchiveResults();
    });
    setupArchivePicker();

    RECIPIENT_FIELDS.forEach(bindRecipientField);

    // „Cc"/„Bcc" neben To: Feld einblenden und hineinspringen
    modalElement.querySelectorAll('[data-show-field]').forEach(btn => {
        btn.addEventListener('click', () => {
            showRecipientField(btn.dataset.showField);
            fieldInput(btn.dataset.showField).focus();
        });
    });

    const editor = modalElement.querySelector('#simpleEditor');

    // Force Enter to insert <br> instead of <div>/<p>
    editor.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) {
            e.preventDefault();
            document.execCommand('insertLineBreak');
        }
    });

    modalElement.querySelectorAll('.simple-toolbar button').forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.preventDefault();
            editor.focus();
            if (btn.dataset.insert) {
                // Platzhalter an der Cursorstelle (z. B. {PracticeTracks}, api/practice-lib.php ersetzt ihn beim Versand)
                const sel = window.getSelection();
                const inEditor = sel?.rangeCount && editor.contains(sel.getRangeAt(0).commonAncestorContainer);
                if (inEditor) document.execCommand('insertText', false, btn.dataset.insert);
                else editor.insertAdjacentHTML('beforeend', `<div>${btn.dataset.insert}</div>`);
                return;
            }
            const cmd = btn.dataset.cmd;
            document.execCommand(cmd, false, null);
        });
    });
}

// ============================================================
// EMPFÄNGER-FELDER (To / Cc / Bcc)
// ============================================================

function fieldGroup(field) {
    return modalElement.querySelector(`.recipients-form-group[data-field="${field}"]`);
}

function fieldInput(field) {
    return fieldGroup(field).querySelector('.recipient-input');
}

function fieldDropdown(field) {
    return fieldGroup(field).querySelector('.email-autocomplete-dropdown');
}

function showRecipientField(field) {
    fieldGroup(field).hidden = false;
    const toggle = modalElement.querySelector(`[data-show-field="${field}"]`);
    if (toggle) toggle.hidden = true;
}

function hideRecipientField(field) {
    fieldGroup(field).hidden = true;
    const toggle = modalElement.querySelector(`[data-show-field="${field}"]`);
    if (toggle) toggle.hidden = false;
}

// Empfänger setzen (Regeln in email-recipients.js) und alle Felder neu zeichnen (Verschieben)
function addToField(email, name, field) {
    const res = placeRecipient(recipients, email, name, field);
    if (res) RECIPIENT_FIELDS.forEach(renderRecipients);
    return res;
}

/*
 * Getippten Rest eines Feldes übernehmen (beim Verlassen und beim Senden — der Klick auf
 * „Send" käme sonst vor dem Blur-Timer, und die Adresse fehlte in der Mail). Beim Verlassen
 * gilt Text ohne Adresse bei offenen Vorschlägen als Suchbegriff und wird verworfen;
 * `searching` misst der Blur-Handler im Moment des Verlassens.
 * → false, wenn ungültiger Text im Feld bleibt.
 */
function commitTypedRecipient(field, { sending = false, searching = false } = {}) {
    clearTimeout(blurTimers[field]);
    const input = fieldInput(field);
    if (acField === field) hideAcDropdown();
    const text = input.value.trim();
    if (!text) return true;
    // Mit „@" ist es eher eine vertippte Adresse als ein Suchbegriff → stehen lassen und melden
    if (!sending && searching && !text.includes('@')) {
        input.value = '';
        return true;
    }
    return handleAddRecipient(field, { refocus: false });
}

function bindRecipientField(field) {
    const input = fieldInput(field);
    const dropdown = fieldDropdown(field);
    const dropdownOpen = () => acField === field && dropdown.classList.contains('visible');

    input.addEventListener('keydown', (e) => {
        // Backspace on empty input → remove last pill (always, regardless of dropdown)
        if (e.key === 'Backspace' && input.value === '' && recipients[field].length > 0) {
            e.preventDefault();
            recipients[field].pop();
            renderRecipients(field);
            hideAcDropdown();
            return;
        }

        // Autocomplete keyboard navigation
        if (dropdownOpen()) {
            if (e.key === 'ArrowDown') {
                e.preventDefault();
                acActiveIndex = Math.min(acActiveIndex + 1, acItems.length - 1);
                updateAcHighlight();
                return;
            }
            if (e.key === 'ArrowUp') {
                e.preventDefault();
                acActiveIndex = Math.max(acActiveIndex - 1, 0);
                updateAcHighlight();
                return;
            }
            if (e.key === 'Enter') {
                e.preventDefault();
                if (acActiveIndex >= 0 && acActiveIndex < acItems.length) {
                    selectAcItem(acItems[acActiveIndex]);
                    input.value = '';
                } else {
                    handleAddRecipient(field);
                }
                hideAcDropdown();
                return;
            }
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();   // nur die Vorschläge schließen, nicht den ganzen Dialog (modal-manager)
                hideAcDropdown();
                return;
            }
        } else if (e.key === 'Enter') {
            e.preventDefault();
            handleAddRecipient(field);
        }
    });

    input.addEventListener('input', () => {
        const query = input.value.trim();
        if (query.length >= 2) {
            showAcSuggestions(query, field);
        } else if (acField === field) {
            hideAcDropdown();
        }
    });

    // Delay to allow click on dropdown items; zurück ins Feld → nichts übernehmen
    input.addEventListener('blur', () => {
        const searching = dropdownOpen();
        blurTimers[field] = setTimeout(() => commitTypedRecipient(field, { searching }), 200);
    });
    input.addEventListener('focus', () => clearTimeout(blurTimers[field]));

    fieldGroup(field).querySelector('.recipients-container').addEventListener('click', () => input.focus());
}

// ============================================================
// AUTOCOMPLETE — Lazy-load contacts & suggestions
// ============================================================

async function ensureContactsLoaded() {
    if (contactsCache) return contactsCache;
    if (contactsLoading) {
        // Wait for ongoing load
        while (contactsLoading) await new Promise(r => setTimeout(r, 50));
        return contactsCache;
    }
    contactsLoading = true;
    try {
        const data = await dataService.loadMultiple(['Benutzer', 'Choirs', 'ChoirMembers']);
        const users = (data.Benutzer || []).map(u => {
            const f = u.fields || u;
            return {
                id: String(u.id || f.id || f.BenutzerID),
                vorname: f.Vorname || '',
                nachname: f.Nachname || '',
                email: String(f.Email || '').trim(),
                aktiv: f.Aktiv !== false && f.Aktiv !== 'false',
                // Permission/Role-Flags fürs virtuelle Gruppen-Matching
                _roles: {
                    chor:           !!(f.Chor),
                    kantor:         !!(f.Kantor),
                    sectionLeader:  isSectionLeader(f),
                    staff:          !!(f.Staff),
                    organist:       !!(f.Organist),
                    schoolservice:  !!(f.Schoolservice),
                    admin:          !!(f.Admin),
                    choir2:         !!(f.Choir),
                },
            };
        }).filter(u => u.email);

        const choirs = (data.Choirs || []).map(c => {
            const f = c.fields || c;
            return {
                id: String(c.id || f.id || f.ChoirsID || f.ChoirID),
                name: f.Name || ''
            };
        });

        const members = (data.ChoirMembers || []).map(m => {
            const f = m.fields || m;
            return {
                choirId: String(f.ChoirID || ''),
                benutzerId: String(f.BenutzerID || ''),
                active: f.Active !== false && f.Active !== 'false'
            };
        });

        // Virtuelle Gruppen aus Boolean-Flags am Benutzer.
        // Aliase erlauben Englisch + Deutsch beim Tippen.
        const ROLE_GROUPS = [
            // „Choir“ (Häkchen Benutzer.Chor) entfernt 29.11.2026: holte auch One-&-Done-Sänger dazu —
            // Chöre kommen nur noch aus der Choirs-Tabelle (Church Choir usw., Abschnitt 1b).
            { key: 'kantor',        label: 'Cantor',           aliases: ['kantor', 'cantor'] },
            { key: 'sectionLeader', label: 'Section Leader',   aliases: ['section leader', 'sectionleader', 'sl'] },
            { key: 'staff',         label: 'Staff',            aliases: ['staff', 'mitarbeiter'] },
            { key: 'organist',      label: 'Organist',         aliases: ['organist', 'orgel'] },
            { key: 'schoolservice', label: 'School Mass',      aliases: ['school', 'schule', 'schoolservice', 'school mass'] },
            { key: 'admin',         label: 'Admin',            aliases: ['admin', 'administrator'] },
        ];

        contactsCache = { users, choirs, members, roleGroups: ROLE_GROUPS };
    } catch (err) {
        logger.error('Failed to load contacts for autocomplete', err);
        contactsCache = { users: [], choirs: [], members: [], roleGroups: [] };
    } finally {
        contactsLoading = false;
    }
    return contactsCache;
}

async function showAcSuggestions(query, field) {
    const contacts = await ensureContactsLoaded();
    // Waehrend des Ladens weitergetippt oder Feld verlassen → veraltete Vorschlaege verwerfen
    const input = fieldInput(field);
    if (document.activeElement !== input || input.value.trim() !== query) return;
    const q = normalizeText(query);
    const results = [];

    /* Schon in DIESEM Feld → nicht vorschlagen. Aus einem anderen Feld wandert die Adresse
       hierher (placeRecipient), z. B. die vorbefüllte Chor-Liste aus To ins Bcc. */
    const selectedEmails = fieldEmails(recipients, field);
    // Gruppen holen niemanden aus dem Bcc (placeRecipients) → die zählen hier nicht mit
    const groupSkip = field === 'bcc' ? selectedEmails : new Set([...selectedEmails, ...fieldEmails(recipients, 'bcc')]);
    const exactEmail = isEmailLike(query) ? query.toLowerCase() : '';

    // 1a. Virtuelle Rollen-Gruppen (basierend auf Boolean-Flags)
    // Match: Query gegen die Aliase. Leere Query bei Focus → alle nicht-leeren Gruppen anzeigen.
    for (const group of (contacts.roleGroups || [])) {
        const matches = q === '' || group.aliases.some(a => normalizeText(a).includes(q))
                                  || normalizeText(group.label).includes(q);
        if (!matches) continue;
        const remaining = contacts.users.filter(u =>
            u._roles?.[group.key] && u.aktiv && u.email &&
            !groupSkip.has(u.email.toLowerCase())
        );
        if (remaining.length > 0) {
            results.push({ type: 'role-group', group, memberCount: remaining.length });
        }
    }

    // 1b. Echte Choir-Gruppen aus der Choirs-Tabelle (falls genutzt)
    const matchingChoirs = contacts.choirs.filter(c => normalizeText(c.name).includes(q));
    for (const choir of matchingChoirs) {
        // Auch inaktive Mitglieder (pausiert, z. B. Auslandssemester) bekommen die Chor-Mails (15.10.2026);
        // deaktivierte Konten (Benutzer.Aktiv = 0) nicht
        const choirMembers = contacts.members.filter(m => m.choirId === choir.id);
        const remainingCount = choirMembers.filter(m => {
            const user = contacts.users.find(u => u.id === m.benutzerId);
            return user && user.aktiv && user.email && !groupSkip.has(user.email.toLowerCase());
        }).length;
        if (remainingCount > 0) {
            results.push({ type: 'choir', choir, memberCount: remainingCount });
        }
    }

    // 2. Users matching query (hide already-selected)
    const isExact = (u) => u.email.toLowerCase() === exactEmail;
    const matchingUsers = contacts.users.filter(u => {
        if (selectedEmails.has(u.email.toLowerCase())) return false;
        const full = normalizeText(`${u.vorname} ${u.nachname} ${u.email}`);
        return full.includes(q);
    }).sort((a, b) => isExact(b) - isExact(a)).slice(0, 8);
    for (const user of matchingUsers) {
        results.push({ type: 'user', user });
    }

    // 3. Manual add option — only a single valid address (a pasted list goes through Enter → split), no exact user match
    if (exactEmail && !selectedEmails.has(exactEmail) && !contacts.users.some(isExact)) {
        results.push({ type: 'manual', email: query });
    }

    hideAcDropdown();
    if (results.length === 0) return;

    acField = field;
    acItems = results;
    /* Ganze Adresse getippt → Enter nimmt genau diese (nicht „joanna@…" für „anna@…"); ohne
       passenden Vorschlag ist nichts vorgewählt und Enter übernimmt den getippten Text. */
    acActiveIndex = exactEmail
        ? results.findIndex(r => r.type === 'manual' || (r.type === 'user' && isExact(r.user)))
        : 0;
    renderAcDropdown(results);
}

function renderAcDropdown(results) {
    let html = '';
    const hasRoleGroups = results.some(r => r.type === 'role-group');
    const hasChoirs = results.some(r => r.type === 'choir');
    const hasUsers = results.some(r => r.type === 'user');

    if (hasRoleGroups) {
        html += `<div class="eac-section-label">Groups</div>`;
        results.filter(r => r.type === 'role-group').forEach((r) => {
            const idx = results.indexOf(r);
            html += `<div class="eac-item${idx === acActiveIndex ? ' active' : ''}" data-index="${idx}">
                <span class="eac-name">👥 ${escHtml(r.group.label)}</span>
                <span class="eac-meta">${r.memberCount} member${r.memberCount !== 1 ? 's' : ''}</span>
            </div>`;
        });
    }

    if (hasChoirs) {
        html += `<div class="eac-section-label">Choir Groups</div>`;
        results.filter(r => r.type === 'choir').forEach((r, i) => {
            const idx = results.indexOf(r);
            html += `<div class="eac-item${idx === acActiveIndex ? ' active' : ''}" data-index="${idx}">
                <span class="eac-name">🎵 ${escHtml(r.choir.name)}</span>
                <span class="eac-meta">${r.memberCount} member${r.memberCount !== 1 ? 's' : ''}</span>
            </div>`;
        });
    }

    if (hasUsers) {
        html += `<div class="eac-section-label">Contacts</div>`;
        results.filter(r => r.type === 'user').forEach((r) => {
            const idx = results.indexOf(r);
            const name = `${r.user.vorname} ${r.user.nachname}`.trim();
            html += `<div class="eac-item${idx === acActiveIndex ? ' active' : ''}" data-index="${idx}">
                <span class="eac-name">👤 ${escHtml(name)}</span>
                <span class="eac-meta">${escHtml(r.user.email)}</span>
            </div>`;
        });
    }

    const manualItem = results.find(r => r.type === 'manual');
    if (manualItem) {
        const idx = results.indexOf(manualItem);
        html += `<div class="eac-item${idx === acActiveIndex ? ' active' : ''}" data-index="${idx}">
            <span class="eac-name">✏️ Add "${escHtml(manualItem.email)}"</span>
        </div>`;
    }

    const dd = fieldDropdown(acField);
    dd.innerHTML = html;
    dd.classList.add('visible');

    // Click handlers
    dd.querySelectorAll('.eac-item').forEach(el => {
        el.addEventListener('mousedown', (e) => {
            e.preventDefault(); // Prevent blur
            const idx = parseInt(el.dataset.index);
            if (idx >= 0 && idx < acItems.length) {
                selectAcItem(acItems[idx]);
                const input = fieldInput(acField);
                input.value = '';
                hideAcDropdown();
                input.focus();
            }
        });
    });
}

function updateAcHighlight() {
    const dd = fieldDropdown(acField);
    dd.querySelectorAll('.eac-item').forEach(el => {
        const idx = parseInt(el.dataset.index);
        el.classList.toggle('active', idx === acActiveIndex);
    });
    // Scroll active item into view
    const active = dd.querySelector('.eac-item.active');
    if (active) active.scrollIntoView({ block: 'nearest' });
}

function hideAcDropdown() {
    modalElement?.querySelectorAll('.email-autocomplete-dropdown').forEach(dd => {
        dd.classList.remove('visible');
        dd.innerHTML = '';
    });
    acItems = [];
    acActiveIndex = -1;
}

function selectAcItem(item) {
    const field = acField;
    if (item.type === 'role-group') {
        addRoleGroupMembers(item.group, field);
    } else if (item.type === 'choir') {
        addChoirMembers(item.choir, field);
    } else if (item.type === 'user') {
        addToField(item.user.email, `${item.user.vorname} ${item.user.nachname}`.trim(), field);
    } else if (item.type === 'manual') {
        addToField(item.email, item.email, field);
    }
}

// „ to Bcc" usw. in der Bestaetigung, damit klar ist, wo die Gruppe gelandet ist
function fieldSuffix(field) {
    return field === 'to' ? '' : ` to ${field === 'cc' ? 'Cc' : 'Bcc'}`;
}

// Gruppe (Liste von Benutzern) in ein Feld; → Anzahl neu gesetzter (inkl. verschobener)
function addGroupToField(users, field, what) {
    const people = users.map(u => ({ email: u.email, name: `${u.vorname} ${u.nachname}`.trim() }));
    const { added, moved, skipped, keptInBcc } = placeRecipients(recipients, people, field);
    if (added) {
        RECIPIENT_FIELDS.forEach(renderRecipients);
        notify.success(`Added ${added} ${what(added)}${fieldSuffix(field)}` + (moved ? ` (${moved} moved from another field)` : ''));
    }
    if (skipped) notify.warning(`${skipped} skipped: invalid email address in the user profile`);
    if (keptInBcc) notify.info(`${keptInBcc} already in Bcc — left there`);
    return added || skipped || keptInBcc;   // nichts Neues, aber gemeldet → nicht „already added"
}

function addRoleGroupMembers(group, field) {
    if (!contactsCache) return;
    const candidates = contactsCache.users.filter(u => u._roles?.[group.key] && u.aktiv && u.email);
    if (!addGroupToField(candidates, field, () => `from "${group.label}"`)) {
        notify.info(`All "${group.label}" members already added`);
    }
}

function addChoirMembers(choir, field) {
    if (!contactsCache) return;
    const users = contactsCache.members
        .filter(m => m.choirId === choir.id)   // auch inaktive Mitglieder, siehe oben
        .map(m => contactsCache.users.find(u => u.id === m.benutzerId))
        .filter(u => u && u.aktiv && u.email);
    if (!addGroupToField(users, field, (n) => `member${n !== 1 ? 's' : ''} from ${choir.name}`)) {
        notify.info(`All members of ${choir.name} already added`);
    }
}

function escHtml(str) {
    const d = document.createElement('div');
    d.textContent = str;
    return d.innerHTML;
}

// ============================================================
// ORIGINAL FUNCTIONS (updated)
// ============================================================

/*
 * Getippten Text als Empfänger übernehmen; mehrere Adressen (eingefügt, mit Komma/Semikolon/
 * Leerzeichen getrennt) gehen einzeln rein. Ungültiges bleibt zum Korrigieren im Feld stehen.
 * → false, wenn etwas Ungültiges übrig ist.
 */
function handleAddRecipient(field, { refocus = true } = {}) {
    const input = fieldInput(field);
    const { valid, invalid } = splitAddresses(input.value);

    for (const email of valid) {
        // Try to find name from contacts cache
        const user = contactsCache?.users.find(u => u.email.toLowerCase() === email.toLowerCase());
        const name = user ? (`${user.vorname} ${user.nachname}`.trim() || email) : email;
        if (!addToField(email, name, field) && valid.length === 1 && !invalid.length) {
            notify.warning('This email is already added');
        }
    }

    input.value = invalid.join(', ');
    if (invalid.length) notify.warning(`Please enter a valid email address ("${invalid[0]}")`);
    if (refocus) input.focus();
    return invalid.length === 0;
}

export async function showEmailModal(options) {
    // Ausnahme „keine Mails" (Benutzer.Restrictions, z. B. Bulletin-Rolle) — mail-send.php sperrt ebenso
    const { authService } = await import('/src/core/auth-service.js');
    if (!authService.canSendEmail()) { notify.warning('Sending emails is not enabled for your account.'); return; }
    // Selbst geschriebene Mails nur vom eigenen Google-Konto (src/core/google-sending.js)
    const gs = await import('/src/core/google-sending.js');
    if (!gs.ensureGoogleSending()) return;
    await ensureStylesLoaded();

    currentOptions = options;
    // Eigene Liste (Pillen entfernen darf das Array des Aufrufers nicht veraendern), Dubletten raus
    recipients = { to: [], cc: [], bcc: [] };
    for (const r of options.recipients || []) {
        if (r?.email) placeRecipient(recipients, String(r.email).trim(), r.name, 'to');
    }
    // Rundmail (z. B. Timesheets → Email people): alle in Bcc, damit niemand die Adressen der anderen sieht
    for (const r of options.bccRecipients || []) {
        if (r?.email) placeRecipient(recipients, String(r.email).trim(), r.name, 'bcc');
    }
    currentPdfBlob = options.pdfBlob;
    currentPdfName = options.pdfName || 'document.pdf';
    currentWebhookUrl = options.webhookUrl;

    // Reset autocomplete
    hideAcDropdown();

    // Reset Inputs & Subject; Cc/Bcc wieder eingeklappt
    RECIPIENT_FIELDS.forEach(field => {
        const input = fieldInput(field);
        input.value = '';
        input.blur();
        clearTimeout(blurTimers[field]);
        if (field !== 'to') hideRecipientField(field);
    });
    if (recipients.bcc.length) showRecipientField('bcc');
    // Eigener Versand (sendOverride, OLQA-Wochenende): jeder Kantor bekommt eine EIGENE Mail mit
    // seinen Noten — Cc/Bcc gäbe es dort nicht, also gar nicht erst anbieten
    modalElement.querySelector('.recipient-field-toggles').hidden = !!options.sendOverride;

    modalElement.querySelector('#emailSubject').value = options.subject || '';
    // Fenstertitel je Aufruf (z. B. „✉ Email people"), sonst wie bisher
    const titleEl = modalElement.querySelector('#emailModalTitle');
    if (titleEl) titleEl.textContent = options.title || '📧 Send Schedule';

    const editor = modalElement.querySelector('#simpleEditor');
    editor.innerHTML = options.bodyText || '';
    // Eigene Signatur ans Ende (sichtbar, änderbar) — nicht doppelt, wenn die Vorlage sie schon enthält
    try {
        const { getSignature, signatureHtml } = await import('/src/core/email-signature.js');
        const sig = await getSignature();
        if (sig && !editor.querySelector('.email-signature')) {
            // Leere Mail (✉-Knopf): eine Zeile zum Schreiben über der Signatur, Cursor dorthin
            const empty = !editor.innerText.trim();
            editor.insertAdjacentHTML('beforeend', (empty ? '<div class="email-write"><br></div>' : '') + signatureHtml(sig));
            if (empty) setTimeout(() => {
                const line = editor.querySelector('.email-write');
                if (!line) return;
                editor.focus();
                const r = document.createRange(); r.setStart(line, 0); r.collapse(true);
                const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(r);
            }, 150);
        }
    } catch (e) { logger.warn('[Email] signature', e); }

    // Manuelle Anhänge bei jedem Öffnen zurücksetzen
    userAttachments = [];
    archiveAttachments = [];
    closeArchivePicker();
    const fileInput = modalElement.querySelector('#emailFileInput');
    if (fileInput) fileInput.value = '';
    renderUploads();

    const attachInfo = modalElement.querySelector('#emailAttachmentInfo');

    if (options.attachmentNote) {
        attachInfo.textContent = options.attachmentNote;
    } else if (currentPdfBlob) {
        const sizeKB = Math.round(currentPdfBlob.size / 1024);
        attachInfo.textContent = `📎 ${currentPdfName} (${sizeKB} KB)`;
    } else if (options.customData?.pdfUrls) {
        attachInfo.textContent = `📎 ${options.customData.pdfUrls.length} Music PDFs linked`;
    } else {
        attachInfo.textContent = '';
    }

    // Zweite Mail als Vorschau (options.secondary) — Haekchen entscheidet, ob sie rausgeht.
    const secBox = modalElement.querySelector('#emailSecondary');
    if (secBox) {
        const sec = options.secondary;
        if (sec && String(sec.recipientsText || '').trim()) {
            secBox.hidden = false;
            secBox.innerHTML = `
                <label class="email-secondary-head">
                    <input type="checkbox" id="emailSecondaryOn" checked>
                    <span>${escapeHtml(sec.label || 'Also send a second email')}</span>
                </label>
                <div class="email-secondary-body">
                    <div class="email-secondary-row"><span>To</span>${escapeHtml(sec.recipientsText)}</div>
                    <div class="email-secondary-row"><span>Subject</span>${escapeHtml(sec.subject || '')}</div>
                    ${sec.hint ? `<div class="email-secondary-hint">${escapeHtml(sec.hint)}</div>` : ''}
                    <details class="email-secondary-details">
                        <summary>Show text</summary>
                        <div class="email-secondary-preview">${sec.bodyHtml || ''}</div>
                    </details>
                </div>`;
        } else {
            secBox.hidden = true;
            secBox.innerHTML = '';
        }
    }

    // Send-Button-Label zuruecksetzen (Provider steht in Settings → Email Sending)
    const sendBtn = modalElement.querySelector('#btnSendEmail');
    if (sendBtn) sendBtn.textContent = '🚀 Send email';

    RECIPIENT_FIELDS.forEach(renderRecipients);
    modalManager.open(modalElement, { closeOnBackdrop: false, closeOnEsc: true, onClose: teardown });
}

function close() {
    if (modalElement) modalManager.close(modalElement);   // → teardown (onClose)
}

/*
 * Bei jedem Schließen (Buttons, Esc über modal-manager): Blur-Timer und Vorschläge weg. Den
 * getippten Rest leeren — ein Blur beim Ausblenden fände dann nichts mehr zu übernehmen.
 */
function teardown() {
    RECIPIENT_FIELDS.forEach(field => {
        clearTimeout(blurTimers[field]);
        fieldInput(field).value = '';
    });
    hideAcDropdown();
}

function renderRecipients(field) {
    const container = fieldGroup(field).querySelector('.recipients-container');
    container.querySelectorAll('.recipient-pill').forEach(pill => pill.remove());
    const input = fieldInput(field);

    recipients[field].forEach((rec, index) => {
        // Vom Aufrufer vorbefüllte Adresse, die nicht wie eine gültige aussieht (Server lässt sie im To weg)
        const invalid = !isEmailLike(rec.email);
        const pill = document.createElement('div');
        pill.className = 'recipient-pill' + (invalid ? ' invalid' : '');
        pill.innerHTML = `<span>${escHtml(rec.name)}</span><span class="remove-pill">×</span>`;
        pill.title = invalid ? `${rec.email} — doesn't look like a valid address` : rec.email;
        pill.querySelector('.remove-pill').addEventListener('click', (e) => {
            e.stopPropagation();
            recipients[field].splice(index, 1);
            renderRecipients(field);
        });
        container.insertBefore(pill, input);
    });
}

async function handleSend() {
    const btn = modalElement.querySelector('#btnSendEmail');
    const originalText = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Sending...';

    try {
        // Noch getippte, nicht bestätigte Adressen mitnehmen (siehe commitTypedRecipient)
        const typedOk = RECIPIENT_FIELDS.map(f => commitTypedRecipient(f, { sending: true })).every(Boolean);
        if (!typedOk) throw new Error('Please fix or remove the invalid address');
        const blocker = sendBlocker(recipients);
        if (blocker) throw new Error(blocker);

        const subject = modalElement.querySelector('#emailSubject').value;
        const editor = modalElement.querySelector('#simpleEditor');

        // Strip inline color styles so email renders in client default (black)
        const cleanHtml = editor.innerHTML.replace(/\s*color\s*:\s*[^;"']+;?/gi, '');

        // Payload als JSON - kantorEmails ist ein echtes Array
        // Leeres To mit Cc/Bcc: mail-send.php setzt den Absender selbst ins To
        const payload = {
            asUser: true,   // vom eigenen Google-Konto (mail-send.php)
            emailSubject: subject,
            emailBodyHtml: cleanHtml,
            emailBodyText: editor.innerText,
            StatusHook: currentOptions?.customData?.StatusHook || 'schedule_email'
        };

        // customData hinzufügen
        if (currentOptions?.customData) {
            const data = currentOptions.customData;
            if (data.pdfUrls) payload.pdfUrls = data.pdfUrls; // Echtes Array der Noten-PDF-URLs
            if (data.pdfItems) payload.pdfItems = data.pdfItems;
            if (data.DienstID) payload.DienstID = data.DienstID;
            if (data.dienstId) payload.dienstId = data.dienstId;
            if (data.dienstName) payload.dienstName = data.dienstName; // Für PDF-Dateiname
            Object.keys(data).forEach(key => {
                if (!['pdfUrls', 'pdfItems', 'StatusHook', 'DienstID', 'dienstId', 'dienstName'].includes(key)) {
                    payload[key] = data[key];
                }
            });
        }

        // Empfänger zuletzt: nur aus den Feldern des Dialogs, customData überschreibt sie nie
        Object.assign(payload, recipientPayload(recipients));

        // Falls pdfBlob vorhanden, als Base64 anhängen
        if (currentPdfBlob) {
            const base64 = await blobToBase64(currentPdfBlob);
            payload.pdfFile = base64;
            payload.pdfFileName = currentPdfName;
        }

        // Manuell hochgeladene Anhänge (beliebiger Dateityp, nicht ins PDF gemerged)
        if (userAttachments.length) {
            payload.attachments = userAttachments.map(({ data, name, mime }) => ({ data, name, mime }));
        }
        // Archiv-Dateien: nur die IDs, der Server liest sie selbst (lokal oder von Drive)
        if (archiveAttachments.length) payload.archiveFiles = archiveAttachments.map(a => a.id);

        const secOn = modalElement.querySelector('#emailSecondaryOn');
        const sendCtx = { secondaryEnabled: secOn ? !!secOn.checked : false };

        // Eigener Versand des Aufrufers (OLQA-Wochenende: jeder Empfänger eine eigene Mail mit
        // seinen Messen). Er meldet selbst EINE Zusammenfassung — kein zusätzliches „Email sent!".
        if (currentOptions?.sendOverride) {
            if (recipients.cc.length || recipients.bcc.length) throw new Error('Cc/Bcc is not available for this email');
            await currentOptions.sendOverride(payload, sendCtx);
            close();
            return;
        }

        // Versand über den Mail-Provider der Instanz (mail-send.php → mail-helper.php)
        const response = await fetch('/api/mail-send.php', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(payload)
        });

        if (!response.ok) {
            let detail = '';
            try {
                const err = await response.json();
                if (err?.error) detail = `: ${err.error}`;
            } catch { /* Nicht-JSON-Antwort ignorieren */ }
            throw new Error(`Server returned ${response.status}${detail}`);
        }
        notify.success('Email sent!');
        // Nachlauf des Aufrufers (z.B. Organisten-Mail + Status „Music sent") — NACH dem
        // erfolgreichen Versand, Fehler dort duerfen den Versand nicht nachtraeglich kippen.
        try { await currentOptions?.onSent?.(payload, sendCtx); }
        catch (hookErr) { logger.warn('Email onSent hook failed', hookErr); }
        close();
    } catch (error) {
        logger.error('Email/Webhook send failed', error);
        const gs = await import('/src/core/google-sending.js');
        if (gs.isGoogleSendingError(error.message)) gs.ensureGoogleSending('Your Google connection has expired or was removed — the email was not sent.');
        else notify.error('Failed: ' + error.message);
    } finally {
        btn.disabled = false;
        btn.textContent = originalText;
    }
}

// Hochgeladene Anhänge als entfernbare Chips rendern.
function renderUploads() {
    const list = modalElement?.querySelector('#emailUploadList');
    if (!list) return;
    list.innerHTML = userAttachments.map((a, i) =>
        `<span class="upload-chip">📎 ${escapeHtml(a.name)} (${Math.round(a.size / 1024)} KB)`
        + `<button type="button" class="remove-upload" data-i="${i}" title="Remove">×</button></span>`
    ).join('') + archiveAttachments.map(a =>
        `<span class="upload-chip archive" title="${escapeHtml(a.name)}">📚 ${escapeHtml(a.work)} · ${escapeHtml(a.label)}`
        + `<button type="button" class="remove-upload" data-archive="${a.id}" title="Remove">×</button></span>`
    ).join('');
}

// ─────────────── Anhänge aus dem Archiv (api/mail-archive.php) ───────────────
// Suche wie im Archiv (wortweise UND), Klick auf ein Stück zeigt seine Dateien, Klick auf eine Datei hängt sie an.

const archivePick = { works: [], work: null, files: [], seq: 0, timer: null };

const ARCHIVE_ICONS = { pdf: '📄', mp3: '🎧', m4a: '🎧', wav: '🎧', ogg: '🎧', mp4: '🎬', mov: '🎬', mid: '🎹', midi: '🎹', png: '🖼️', jpg: '🖼️' };

async function archiveApi(params) {
    const res = await fetch('/api/mail-archive.php?' + new URLSearchParams(params), { credentials: 'same-origin' });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.error || `HTTP ${res.status}`);
    return d;
}

function setupArchivePicker() {
    const btn = modalElement.querySelector('#btnAttachArchive');
    const picker = modalElement.querySelector('#emailArchivePicker');
    const input = modalElement.querySelector('#emailArchiveSearch');
    btn.addEventListener('click', () => {
        if (!picker.hidden) { closeArchivePicker(); return; }
        picker.hidden = false;
        renderArchiveResults();
        input.focus();
        input.select();
    });
    input.addEventListener('input', () => {
        clearTimeout(archivePick.timer);
        archivePick.timer = setTimeout(runArchiveSearch, 250);
    });
    // Escape schließt nur die Auswahl, nicht das ganze Mail-Fenster
    picker.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeArchivePicker(); btn.focus(); }
    });
    picker.addEventListener('click', async (e) => {
        const back = e.target.closest('[data-arch-back]');
        if (back) { archivePick.work = null; renderArchiveResults(); input.focus(); return; }
        const w = e.target.closest('[data-arch-work]');
        if (w) {
            const seq = ++archivePick.seq;
            archivePick.work = { id: Number(w.dataset.archWork), title: w.dataset.title, loading: true };
            renderArchiveResults();
            try {
                const d = await archiveApi({ work: archivePick.work.id });
                if (seq !== archivePick.seq) return;
                archivePick.work = d.work;
                archivePick.files = d.files || [];
            } catch (err) { notify.error('Could not load the files: ' + err.message); archivePick.work = null; }
            renderArchiveResults();
            return;
        }
        const f = e.target.closest('[data-arch-file]');
        if (f) {
            const id = Number(f.dataset.archFile);
            if (archiveAttachments.some(a => a.id === id)) {
                archiveAttachments = archiveAttachments.filter(a => a.id !== id);
            } else {
                const file = archivePick.files.find(x => x.id === id);
                if (file) archiveAttachments.push({ id, name: file.name, label: file.label, work: archivePick.work.title });
            }
            renderUploads();
            renderArchiveResults();
        }
    });
    // Klick außerhalb schließt die Auswahl
    document.addEventListener('mousedown', (e) => {
        if (!picker.hidden && !picker.contains(e.target) && !btn.contains(e.target)) closeArchivePicker();
    });
}

function closeArchivePicker() {
    const picker = modalElement?.querySelector('#emailArchivePicker');
    if (picker) picker.hidden = true;
}

async function runArchiveSearch() {
    const q = modalElement.querySelector('#emailArchiveSearch').value.trim();
    const seq = ++archivePick.seq;
    archivePick.work = null;
    if (!q) { archivePick.works = []; renderArchiveResults(); return; }
    try {
        const d = await archiveApi({ search: q });
        if (seq !== archivePick.seq) return;   // überholt
        archivePick.works = d.works || [];
        archivePick.searched = q;
    } catch (err) { notify.error('Archive search failed: ' + err.message); }
    renderArchiveResults();
}

function renderArchiveResults() {
    const box = modalElement?.querySelector('#emailArchiveResults');
    if (!box) return;
    const w = archivePick.work;
    if (w) {
        const head = `<button type="button" class="archive-back" data-arch-back>‹ Back</button>`
            + `<div class="archive-work-head"><strong>${escapeHtml(w.title)}</strong>${w.composer ? ` <span>${escapeHtml(w.composer)}</span>` : ''}</div>`;
        if (w.loading) { box.innerHTML = head + '<div class="archive-empty">Loading…</div>'; return; }
        if (!archivePick.files.length) { box.innerHTML = head + '<div class="archive-empty">No files for this piece.</div>'; return; }
        box.innerHTML = head + archivePick.files.map(f => {
            const on = archiveAttachments.some(a => a.id === f.id);
            return `<button type="button" class="archive-row archive-file${on ? ' on' : ''}" data-arch-file="${f.id}" title="${escapeHtml(f.name)}">`
                + `<span class="archive-ic">${ARCHIVE_ICONS[f.ext] || '📎'}</span>`
                + `<span class="archive-main">${escapeHtml(f.label)}<small>${escapeHtml([f.type, f.ext.toUpperCase()].filter(Boolean).join(' · '))}</small></span>`
                + `<span class="archive-add">${on ? '✓ Attached' : '+ Attach'}</span></button>`;
        }).join('');
        return;
    }
    if (!archivePick.searched || !modalElement.querySelector('#emailArchiveSearch').value.trim()) {
        box.innerHTML = '<div class="archive-empty">Type a title or composer, then pick a piece to see its files.</div>';
        return;
    }
    if (!archivePick.works.length) { box.innerHTML = '<div class="archive-empty">Nothing found.</div>'; return; }
    box.innerHTML = archivePick.works.map(x =>
        `<button type="button" class="archive-row" data-arch-work="${x.id}" data-title="${escapeHtml(x.title)}"${x.files ? '' : ' disabled'}>`
        + `<span class="archive-main">${escapeHtml(x.title)}<small>${escapeHtml([x.composer, x.voicing].filter(Boolean).join(' · '))}</small></span>`
        + `<span class="archive-count">${x.files ? `${x.files} file${x.files === 1 ? '' : 's'} ›` : 'no files'}</span></button>`
    ).join('');
}

// Helper: Blob zu Base64 konvertieren
function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onloadend = () => {
            const base64 = reader.result.split(',')[1]; // Nur den Base64-Teil
            resolve(base64);
        };
        reader.onerror = reject;
        reader.readAsDataURL(blob);
    });
}
