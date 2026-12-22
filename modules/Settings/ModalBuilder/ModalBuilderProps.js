/**
 * /modules/Settings/ModalBuilder/ModalBuilderProps.js
 * Properties panel (right side) - context-sensitive editing.
 *
 * Shows different forms depending on selection:
 * - Field selected: label, dbKey, type, category, tag filter, column, etc.
 * - Section selected: title, columns, collapsible
 * - Nothing selected: modal-level options (title, email, download, behaviors)
 */

import { MUSIC_FIELD_REGISTRY } from '/src/core/MusicFieldRegistry.js';
import { getAvailableBehaviors } from '/src/core/ModalBehaviors.js';
import { dataService } from '/src/core/data-service.js';
import { configService } from '/src/core/config-service.js';
import { escapeHtml } from '/src/core/utils.js';

export class ModalBuilderProps {
    constructor(container, layout, callbacks) {
        this.container = container;
        this.layout = layout;
        this.callbacks = callbacks;
        this.mode = callbacks.mode || layout.mode || 'service';
    }

    setLayout(layout) {
        this.layout = layout;
        this.mode = layout.mode || 'service';
    }

    // ============================================================
    // MODAL-LEVEL PROPERTIES
    // ============================================================

    showModalProps() {
        const behaviors = this.layout.behaviors || [];
        const allBehaviors = getAvailableBehaviors();
        const isArchive = this.mode === 'archive';

        // Filter behaviors by mode; some archive behaviors are always-on or auto-derived from fields
        const ARCHIVE_HIDDEN = ['archive-edit-toggle', 'archive-delete', 'archive-verses', 'archive-alleluia-refrain'];
        const modeBehaviors = allBehaviors.filter(b =>
            isArchive
                ? b.name.startsWith('archive-') && !ARCHIVE_HIDDEN.includes(b.name)
                : !b.name.startsWith('archive-')
        );
        const nonButtonBehaviors = modeBehaviors.filter(b => !b.hasButton);
        const buttonBehaviors = modeBehaviors.filter(b => b.hasButton);

        const isChecked = (name) => behaviors.some(b => (typeof b === 'string' ? b : b.name) === name);

        // Check if Notes field is already placed (single-use)
        const notesUsed = (this.layout.sections || []).some(sec =>
            (sec.fields || []).some(f => f.type === 'textarea' && (f.dbKey === 'Bemerkung' || f.id === 'Bemerkung'))
        );

        // Collect placed button behaviors (in sections or in behaviors array)
        const usedBtns = new Set();
        for (const sec of (this.layout.sections || [])) {
            for (const f of (sec.fields || [])) {
                if (f.type === 'behavior-button' && f.behaviorName) usedBtns.add(f.behaviorName);
            }
        }
        for (const b of behaviors) {
            const name = typeof b === 'string' ? b : b.name;
            if (buttonBehaviors.some(bd => bd.name === name)) usedBtns.add(name);
        }

        this.container.innerHTML = `
            <div class="mb-props-header">Modal Settings</div>

            <div class="mb-props-group">
                <label class="mb-props-label">Modal Title</label>
                <input type="text" class="mb-props-input" id="mpTitle" value="${escapeHtml(this.layout.modalTitle || '')}" />
            </div>

            ${nonButtonBehaviors.length > 0 ? `
                <div class="mb-props-divider"></div>
                <div class="mb-props-subheader">Behaviors</div>
                ${nonButtonBehaviors.map(b => `
                    <div class="mb-props-behavior-row">
                        <label class="mb-props-checkbox" title="${escapeHtml(b.description)}">
                            <input type="checkbox" data-behavior="${b.name}" ${isChecked(b.name) ? 'checked' : ''} />
                            <span>${escapeHtml(b.label)}</span>
                        </label>
                    </div>
                `).join('')}
            ` : ''}

            <div class="mb-props-divider"></div>
            <div class="mb-props-subheader">Buttons</div>
            <div class="mb-props-info" style="font-size:10px;margin-bottom:6px;">
                Drag into the header, footer, or a section
            </div>
            ${buttonBehaviors.map(b => {
                const used = usedBtns.has(b.name);
                return `
                <div class="mb-props-drag-btn ${used ? 'used' : ''}"
                     ${used ? '' : 'draggable="true"'}
                     data-behavior-drag="true"
                     data-behavior-name="${escapeHtml(b.name)}"
                     data-behavior-label="${escapeHtml(b.label)}"
                     title="${escapeHtml(b.description)}">
                    <span class="mb-pdb-icon">${used ? '&#10003;' : '&#9881;'}</span>
                    <span>${escapeHtml(b.label)}</span>
                </div>
                `;
            }).join('')}

            ${isArchive ? `
                <div class="mb-props-divider"></div>
                <div class="mb-props-subheader">Colors</div>
                <div class="mb-props-group">
                    <label class="mb-props-label">Header Gradient</label>
                    <div class="mb-color-row">
                        <input type="color" class="mb-color-picker" id="mpGradStart" value="${escapeHtml((this.layout.headerGradient || '#1e3a5f, #2d5a87').split(',')[0].trim())}" title="Start" />
                        <span class="mb-color-arrow">&rarr;</span>
                        <input type="color" class="mb-color-picker" id="mpGradEnd" value="${escapeHtml((this.layout.headerGradient || '#1e3a5f, #2d5a87').split(',')[1]?.trim() || '#2d5a87')}" title="End" />
                    </div>
                </div>
                <div class="mb-props-group">
                    <label class="mb-props-label">Accent Color</label>
                    <div class="mb-color-row">
                        <input type="color" class="mb-color-picker" id="mpAccentPicker" value="${escapeHtml(this.layout.accentColor || '#2196F3')}" />
                        <input type="text" class="mb-props-input mb-color-text" id="mpAccentColor" value="${escapeHtml(this.layout.accentColor || '#2196F3')}" placeholder="#2196F3" />
                    </div>
                </div>
            ` : `
                <div class="mb-props-divider"></div>
                <div class="mb-props-subheader">Other</div>
                <div class="mb-props-info" style="font-size:10px;margin-bottom:6px;">
                    Drag into a section
                </div>
                ${notesUsed ? '' : `
                    <div class="mb-props-drag-btn"
                         draggable="true"
                         data-other-drag="true"
                         data-field-type="textarea">
                        <span class="mb-pdb-icon">&#128196;</span>
                        <span>Notes</span>
                    </div>
                `}
                <div class="mb-props-drag-btn"
                     draggable="true"
                     data-other-drag="true"
                     data-field-type="spacer">
                    <span class="mb-pdb-icon">&#8597;</span>
                    <span>Spacer</span>
                </div>
            `}
        `;

        // Bind events
        this.container.querySelector('#mpTitle').onblur = (e) => {
            this.layout.modalTitle = e.target.value;
            this.callbacks.onChange();
        };

        // Archive color bindings
        if (isArchive) {
            // Gradient color pickers
            const gradStart = this.container.querySelector('#mpGradStart');
            const gradEnd = this.container.querySelector('#mpGradEnd');
            const updateGradient = () => {
                this.layout.headerGradient = `${gradStart.value}, ${gradEnd.value}`;
                this.callbacks.onChange();
            };
            if (gradStart) gradStart.oninput = updateGradient;
            if (gradEnd) gradEnd.oninput = updateGradient;

            // Accent color picker + text sync
            const accentPicker = this.container.querySelector('#mpAccentPicker');
            const accentText = this.container.querySelector('#mpAccentColor');
            if (accentPicker) {
                accentPicker.oninput = () => {
                    this.layout.accentColor = accentPicker.value;
                    if (accentText) accentText.value = accentPicker.value;
                    this.callbacks.onChange();
                };
            }
            if (accentText) {
                accentText.onblur = () => {
                    this.layout.accentColor = accentText.value;
                    if (accentPicker) accentPicker.value = accentText.value;
                    this.callbacks.onChange();
                };
            }
        }

        // Behavior checkboxes (non-button only)
        this.container.querySelectorAll('[data-behavior]').forEach(cb => {
            cb.onchange = () => {
                const name = cb.dataset.behavior;
                const current = this.layout.behaviors || [];

                if (cb.checked) {
                    if (!current.some(b => (typeof b === 'string' ? b : b.name) === name)) {
                        current.push({ name });
                    }
                } else {
                    const idx = current.findIndex(b => (typeof b === 'string' ? b : b.name) === name);
                    if (idx !== -1) current.splice(idx, 1);
                }
                this.layout.behaviors = current;
                this.callbacks.onChange();
            };
        });

        // Drag start for behavior button items
        this.container.querySelectorAll('.mb-props-drag-btn:not(.used)').forEach(item => {
            item.addEventListener('dragstart', (e) => {
                let data;
                if (item.dataset.behaviorDrag) {
                    data = {
                        paletteItem: true,
                        fieldType: 'behavior-button',
                        behaviorName: item.dataset.behaviorName,
                        behaviorLabel: item.dataset.behaviorLabel
                    };
                } else if (item.dataset.otherDrag) {
                    data = {
                        paletteItem: true,
                        fieldType: item.dataset.fieldType,
                        registryKey: null
                    };
                }
                if (data) {
                    e.dataTransfer.setData('text/plain', JSON.stringify(data));
                    e.dataTransfer.effectAllowed = 'copy';
                    item.classList.add('dragging');
                }
            });
            item.addEventListener('dragend', () => item.classList.remove('dragging'));
        });

    }

    // ============================================================
    // SECTION PROPERTIES
    // ============================================================

    showSectionProps(sectionId) {
        const section = this.layout.sections.find(s => s.id === sectionId);
        if (!section) return this.showModalProps();
        const isArchive = this.mode === 'archive';

        this.container.innerHTML = `
            <div class="mb-props-header">Section Settings</div>

            <div class="mb-props-group">
                <label class="mb-props-label">Title</label>
                <input type="text" class="mb-props-input" id="spTitle" value="${escapeHtml(section.title || '')}" />
            </div>

            ${!isArchive ? `
                <div class="mb-props-group">
                    <label class="mb-props-label">Columns</label>
                    <div class="mb-props-btn-group">
                        ${[1, 2, 3].map(n => `
                            <button class="mb-props-btn ${section.columns === n ? 'active' : ''}" data-cols="${n}">${n}</button>
                        `).join('')}
                    </div>
                </div>
            ` : `
                <div class="mb-props-info" style="font-size:11px;">Archive sections use row-based layout (configured per field).</div>
            `}

            <label class="mb-props-checkbox">
                <input type="checkbox" id="spCollapsible" ${section.collapsible ? 'checked' : ''} />
                <span>Collapsible</span>
            </label>

            ${!isArchive ? `
                <label class="mb-props-checkbox">
                    <input type="checkbox" id="spRowFlow" ${section.flow === 'row' ? 'checked' : ''} />
                    <span>Row Flow (left→right order)</span>
                </label>
                <div class="mb-props-info" style="font-size:11px;margin-top:2px;">
                    Fields read row by row, left→right. Hidden fields collapse without reversing the order.
                </div>
            ` : ''}

            ${section.columns > 1 ? `
                <div class="mb-props-divider"></div>
                <div class="mb-props-group">
                    <label class="mb-props-label">Column Widths</label>
                    <div class="mb-props-info" id="spWidthsDisplay">
                        ${(section.columnWidths || Array(section.columns).fill(Math.round(100 / section.columns))).map(w => Math.round(w) + '%').join(' / ')}
                    </div>
                    ${section.columnWidths ? `<button class="mb-props-btn" id="spResetWidths" style="margin-top:4px;font-size:12px;">Reset Equal</button>` : ''}
                </div>
                <div class="mb-props-info" style="font-size:11px;">Drag the divider between columns to resize.</div>
            ` : ''}

            <div class="mb-props-divider"></div>

            <div class="mb-props-group">
                <label class="mb-props-label">Section ID</label>
                <input type="text" class="mb-props-input" value="${escapeHtml(section.id)}" readonly disabled />
            </div>

            <div class="mb-props-info">Fields: ${(section.fields || []).length}</div>
        `;

        // Events
        this.container.querySelector('#spTitle').onblur = (e) => {
            section.title = e.target.value;
            this.callbacks.onChange();
        };
        this.container.querySelector('#spCollapsible').onchange = (e) => {
            section.collapsible = e.target.checked;
            this.callbacks.onChange();
        };
        const rowFlowCb = this.container.querySelector('#spRowFlow');
        if (rowFlowCb) {
            rowFlowCb.onchange = (e) => {
                if (e.target.checked) {
                    section.flow = 'row';
                    // Alle Felder in eine Spalte normalisieren, damit Reorder als EINE Liste läuft
                    (section.fields || []).forEach(f => { f.column = 0; });
                } else {
                    delete section.flow;
                }
                this.callbacks.onChange();
                this.showSectionProps(sectionId);
            };
        }
        this.container.querySelectorAll('[data-cols]').forEach(btn => {
            btn.onclick = () => {
                section.columns = parseInt(btn.dataset.cols);
                delete section.columnWidths; // Reset to equal
                section.fields.forEach(f => {
                    if (f.column >= section.columns) f.column = section.columns - 1;
                });
                this.showSectionProps(sectionId);
                this.callbacks.onChange();
            };
        });

        const resetBtn = this.container.querySelector('#spResetWidths');
        if (resetBtn) {
            resetBtn.onclick = () => {
                delete section.columnWidths;
                this.showSectionProps(sectionId);
                this.callbacks.onChange();
            };
        }
    }

    // ============================================================
    // FIELD PROPERTIES
    // ============================================================

    showFieldProps(fieldId) {
        let field = null;
        let sectionId = null;
        for (const section of this.layout.sections) {
            const f = section.fields?.find(fld => fld.id === fieldId);
            if (f) {
                field = f;
                sectionId = section.id;
                break;
            }
        }

        if (!field) return this.showModalProps();

        const section = this.layout.sections.find(s => s.id === sectionId);
        const isMusicSelect = field.type === 'music-select';
        const isBehaviorBtn = field.type === 'behavior-button';
        const isArchiveField = field.type?.startsWith('archive-');
        const isFixedType = isMusicSelect || isBehaviorBtn || isArchiveField;
        const registryEntry = field.registryKey ? MUSIC_FIELD_REGISTRY[field.registryKey] : null;

        // Build mode-specific field props HTML
        let fieldPropsHtml = '';
        if (isArchiveField) {
            fieldPropsHtml = `
                <div class="mb-props-group">
                    <label class="mb-props-label">Columns in Row</label>
                    <div class="mb-props-btn-group">
                        ${[1, 2, 3].map(n => `
                            <button class="mb-props-btn ${(field.rowColumns || 1) === n ? 'active' : ''}" data-row-cols="${n}">${n}</button>
                        `).join('')}
                    </div>
                </div>
                ${field.type === 'archive-divider' ? `
                    <div class="mb-props-group">
                        <label class="mb-props-label">Divider Label</label>
                        <input type="text" class="mb-props-input" id="fpDividerLabel"
                               value="${escapeHtml(field.label || '')}" placeholder="e.g., Hymnal Info" />
                    </div>
                ` : ''}
            `;
        } else {
            let behaviorBtnHtml = '';
            if (isBehaviorBtn) {
                const bEntry = (this.layout.behaviors || []).find(b => (typeof b === 'object' ? b.name : b) === field.behaviorName);
                const bAdminOnly = bEntry && typeof bEntry === 'object' && bEntry.adminOnly ? true : false;
                behaviorBtnHtml = `
                    <div class="mb-props-group">
                        <label class="mb-props-label">Behavior</label>
                        <input type="text" class="mb-props-input" value="${escapeHtml(field.behaviorName || '')}" readonly disabled />
                    </div>
                    <label class="mb-props-checkbox">
                        <input type="checkbox" id="fpAdminOnly" ${bAdminOnly ? 'checked' : ''} />
                        <span>Admin Only</span>
                    </label>
                    <div class="mb-props-info mb-props-info-accent" style="font-size:11px;">
                        Button is rendered inside the section instead of header/footer.
                    </div>
                    ${this._renderEmailTemplateSection(field.behaviorName)}
                `;
            }
            fieldPropsHtml = `
                <div class="mb-props-group">
                    <label class="mb-props-label">Label</label>
                    <input type="text" class="mb-props-input" id="fpLabel" value="${escapeHtml(field.label || '')}" />
                </div>
                ${behaviorBtnHtml}
                ${!isBehaviorBtn && !isMusicSelect ? `
                    <div class="mb-props-group">
                        <label class="mb-props-label">DB Key (Ninox field name)</label>
                        <input type="text" class="mb-props-input" id="fpDbKey"
                               value="${escapeHtml(field.dbKey || registryEntry?.dbKey || '')}"
                               placeholder="${registryEntry?.dbKey || 'e.g., Custom_MyField'}" />
                    </div>
                ` : ''}
            `;
        }

        this.container.innerHTML = `
            <div class="mb-props-header">Field: ${escapeHtml(field.label || field.id)}</div>
            ${fieldPropsHtml}

            ${isMusicSelect ? (() => {
                const categoryRecords = dataService.get('Category') || [];
                const allCats = categoryRecords
                    .map(c => ({ key: (c.Category || '').toLowerCase(), label: c.Category || '' }))
                    .filter(c => c.key)
                    .sort((a, b) => a.label.localeCompare(b.label));
                const checkedCats = field.overrides?.categories || (registryEntry?.categories) || (registryEntry?.category ? [registryEntry.category] : []);
                return `
                <div class="mb-props-group">
                    <label class="mb-props-label">Allowed Categories</label>
                    <div class="mb-props-cat-list" id="fpCategories">
                        ${allCats.map(cat => `
                            <label class="mb-props-cat-item">
                                <input type="checkbox" value="${cat.key}" ${checkedCats.includes(cat.key) ? 'checked' : ''} />
                                <span>${escapeHtml(cat.label)}</span>
                            </label>
                        `).join('')}
                    </div>
                    <div class="mb-props-info">Registry default: ${escapeHtml(registryEntry?.category || 'all')}</div>
                </div>
                <div class="mb-props-group">
                    <label class="mb-props-label">Tag Filter</label>
                    <input type="text" class="mb-props-input" id="fpTagFilter"
                           value="${escapeHtml(field.overrides?.tagFilter || '')}"
                           placeholder="e.g., wedding, funeral" />
                </div>
                <label class="mb-props-checkbox">
                    <input type="checkbox" id="fpRequireTag" ${field.overrides?.requireTag ? 'checked' : ''} />
                    <span>Require Tag</span>
                </label>
                <label class="mb-props-checkbox">
                    <input type="checkbox" id="fpAcclamation" ${field.overrides?.acclamation ? 'checked' : ''} />
                    <span>Acclamation</span>
                </label>
            `;
            })() : ''}

            ${field.type === 'text' || field.type === 'textarea' ? `
                <label class="mb-props-checkbox">
                    <input type="checkbox" id="fpShowLabel" ${field.hideLabel ? '' : 'checked'} />
                    <span>Show Label</span>
                </label>
                <div class="mb-props-group">
                    <label class="mb-props-label">Placeholder</label>
                    <input type="text" class="mb-props-input" id="fpPlaceholder"
                           value="${escapeHtml(field.placeholder || '')}" />
                </div>
            ` : ''}

            ${field.type === 'time-pair' ? `
                <div class="mb-props-group">
                    <label class="mb-props-label">Pair Index</label>
                    <input type="number" class="mb-props-input" id="fpPairIndex" min="1" max="20"
                           value="${field.pairIndex || 1}" />
                </div>
                <div class="mb-props-group">
                    <label class="mb-props-label">DB Key From</label>
                    <input type="text" class="mb-props-input" id="fpDbKeyVon"
                           value="${escapeHtml(field.dbKeyVon || '')}" placeholder="ChoirVon${field.pairIndex || 1}" />
                </div>
                <div class="mb-props-group">
                    <label class="mb-props-label">DB Key To</label>
                    <input type="text" class="mb-props-input" id="fpDbKeyBis"
                           value="${escapeHtml(field.dbKeyBis || '')}" placeholder="ChoirBis${field.pairIndex || 1}" />
                </div>
            ` : ''}

            ${field.type === 'spacer' ? `
                <div class="mb-props-group">
                    <label class="mb-props-label">Height (px)</label>
                    <input type="range" id="fpHeight" min="8" max="120" step="4"
                           value="${field.height || 56}" style="width:100%" />
                    <span class="mb-props-info" id="fpHeightVal">${field.height || 56}px</span>
                </div>
            ` : ''}

            ${field.type === 'textarea' ? `
                <div class="mb-props-group">
                    <label class="mb-props-label">Height (px)</label>
                    <input type="range" id="fpTextareaHeight" min="40" max="300" step="10"
                           value="${field.height || 50}" style="width:100%" />
                    <span class="mb-props-info" id="fpTextareaHeightVal">${field.height || 50}px</span>
                </div>
            ` : ''}

            ${field.type === 'dismissal' ? (() => {
                // Dropdown nur mit Werken die den Tag "dismissal" tragen (Works.Tags).
                const allWorks = dataService.get('Works') || [];
                const dismissalWorks = allWorks
                    .filter(w => String(w.Tags || '').toLowerCase().includes('dismissal'))
                    .sort((a, b) => (a.Title || '').localeCompare(b.Title || ''));
                const currentDefault = field.defaultWorkId || '';
                return `
                <div class="mb-props-divider"></div>
                <div class="mb-props-group">
                    <label class="mb-props-label">Default Hymn (auto-selected on new service)</label>
                    <select class="mb-props-input" id="fpDismissalDefault">
                        <option value="">— None —</option>
                        ${dismissalWorks.map(w => {
                            const wid = w.WorksID || w.id;
                            const sel = String(currentDefault) === String(wid) ? 'selected' : '';
                            return `<option value="${wid}" ${sel}>${escapeHtml(w.Title || '')}</option>`;
                        }).join('')}
                    </select>
                    <div class="mb-props-info">Only works with Liturgical Use = "Dismissal" (${dismissalWorks.length} available)</div>
                </div>
                <label class="mb-props-checkbox">
                    <input type="checkbox" id="fpDismissalHideHymn"
                           ${field.hideHymnWhenInactive === false ? '' : 'checked'} />
                    <span>Hide hymn selection when toggle is off</span>
                </label>
                <label class="mb-props-checkbox">
                    <input type="checkbox" id="fpDismissalHideNote"
                           ${field.hideNoteWhenInactive === false ? '' : 'checked'} />
                    <span>Hide note field when toggle is off</span>
                </label>
            `;})() : ''}

            ${section && !isArchiveField && section.flow !== 'row' ? `
                <div class="mb-props-divider"></div>
                <div class="mb-props-group">
                    <label class="mb-props-label">Column</label>
                    <div class="mb-props-btn-group">
                        ${Array.from({ length: section.columns }, (_, i) => `
                            <button class="mb-props-btn ${field.column === i ? 'active' : ''}" data-col="${i}">${i === 0 ? 'Left' : i === 1 ? 'Right' : `Col ${i + 1}`}</button>
                        `).join('')}
                    </div>
                </div>
            ` : ''}
            ${section && !isArchiveField && section.flow === 'row' ? `
                <div class="mb-props-divider"></div>
                <div class="mb-props-info" style="font-size:11px;">Row Flow: position is set by the order on the canvas (left→right, then next row).</div>
            ` : ''}

            ${!isArchiveField ? `
                <div class="mb-props-divider"></div>
                <div class="mb-props-group">
                    <label class="mb-props-label">Field ID</label>
                    <input type="text" class="mb-props-input" id="fpId" value="${escapeHtml(field.id)}" />
                </div>
            ` : ''}
        `;

        // Bind events
        const labelInput = this.container.querySelector('#fpLabel');
        if (labelInput) {
            labelInput.onblur = (e) => {
                field.label = e.target.value;
                this.callbacks.onChange();
            };
        }

        // Archive field bindings
        if (isArchiveField) {
            this.container.querySelectorAll('[data-row-cols]').forEach(btn => {
                btn.onclick = () => {
                    field.rowColumns = parseInt(btn.dataset.rowCols);
                    // Recalc all rows in the section after column change
                    const sec = this.layout.sections.find(s => s.id === sectionId);
                    if (sec) {
                        // Fields with same rowColumns group together naturally via recalc
                        this.callbacks.onChange();
                    }
                    this.showFieldProps(fieldId);
                };
            });
            const divLabelInput = this.container.querySelector('#fpDividerLabel');
            if (divLabelInput) {
                divLabelInput.onblur = (e) => {
                    field.label = e.target.value;
                    this.callbacks.onChange();
                };
            }
        }

        const dbKeyInput = this.container.querySelector('#fpDbKey');
        if (dbKeyInput) {
            dbKeyInput.onblur = (e) => {
                field.dbKey = e.target.value || undefined;
                this.callbacks.onChange();
            };
        }

        const idInput = this.container.querySelector('#fpId');
        if (idInput) {
            idInput.onblur = (e) => {
                const newId = e.target.value.trim();
                if (newId && newId !== field.id) {
                    field.id = newId;
                    this.callbacks.onChange();
                }
            };
        }

        // Music-select specific
        if (isMusicSelect) {
            const catList = this.container.querySelector('#fpCategories');
            if (catList) {
                catList.querySelectorAll('input[type=checkbox]').forEach(cb => {
                    cb.onchange = () => {
                        const totalCats = catList.querySelectorAll('input[type=checkbox]').length;
                        const checked = Array.from(catList.querySelectorAll('input[type=checkbox]:checked')).map(c => c.value);
                        if (!field.overrides) field.overrides = {};
                        // If all or none checked, clear override (use registry default)
                        if (checked.length === 0 || checked.length === totalCats) {
                            delete field.overrides.categories;
                            delete field.overrides.category;
                        } else {
                            field.overrides.categories = checked;
                            delete field.overrides.category;
                        }
                        this.callbacks.onChange();
                    };
                });
            }

            const tagInput = this.container.querySelector('#fpTagFilter');
            if (tagInput) {
                tagInput.onblur = (e) => {
                    if (!field.overrides) field.overrides = {};
                    field.overrides.tagFilter = e.target.value || undefined;
                    if (!field.overrides.tagFilter) delete field.overrides.tagFilter;
                    this.callbacks.onChange();
                };
            }

            const reqTag = this.container.querySelector('#fpRequireTag');
            if (reqTag) {
                reqTag.onchange = (e) => {
                    if (!field.overrides) field.overrides = {};
                    field.overrides.requireTag = e.target.checked;
                    if (!field.overrides.requireTag) delete field.overrides.requireTag;
                    this.callbacks.onChange();
                };
            }

            const acclCb = this.container.querySelector('#fpAcclamation');
            if (acclCb) {
                acclCb.onchange = (e) => {
                    if (!field.overrides) field.overrides = {};
                    field.overrides.acclamation = e.target.checked;
                    if (!field.overrides.acclamation) delete field.overrides.acclamation;
                    this.callbacks.onChange();
                };
            }
        }

        // Spacer height - live update canvas on drag
        const heightSlider = this.container.querySelector('#fpHeight');
        if (heightSlider) {
            heightSlider.oninput = (e) => {
                field.height = parseInt(e.target.value);
                const valEl = this.container.querySelector('#fpHeightVal');
                if (valEl) valEl.textContent = field.height + 'px';
                // Live-update the spacer in canvas without full rerender
                const spacerEl = document.querySelector(`[data-field-id="${field.id}"].mb-canvas-spacer`);
                if (spacerEl) {
                    spacerEl.style.height = Math.max(Math.round(field.height * 0.7), 16) + 'px';
                    const lbl = spacerEl.querySelector('.mb-spacer-label');
                    if (lbl) lbl.textContent = '\u2195 ' + field.height + 'px';
                }
            };
            heightSlider.onchange = () => this.callbacks.onChange();
        }

        // Textarea height - live update canvas on drag
        const textareaSlider = this.container.querySelector('#fpTextareaHeight');
        if (textareaSlider) {
            textareaSlider.oninput = (e) => {
                field.height = parseInt(e.target.value);
                const valEl = this.container.querySelector('#fpTextareaHeightVal');
                if (valEl) valEl.textContent = field.height + 'px';
                // Live-update textarea in canvas
                const taEl = document.querySelector(`[data-field-id="${field.id}"].mb-canvas-textarea`);
                if (taEl) {
                    taEl.style.minHeight = Math.max(Math.round(field.height * 0.5), 32) + 'px';
                    const badge = taEl.querySelector('.mb-field-type-badge');
                    if (badge) badge.textContent = field.height + 'px';
                }
            };
            textareaSlider.onchange = () => this.callbacks.onChange();
        }

        // Show/hide label
        const showLabelCb = this.container.querySelector('#fpShowLabel');
        if (showLabelCb) {
            showLabelCb.onchange = (e) => {
                field.hideLabel = !e.target.checked;
                if (!field.hideLabel) delete field.hideLabel;
                this.callbacks.onChange();
            };
        }

        // Placeholder
        const phInput = this.container.querySelector('#fpPlaceholder');
        if (phInput) {
            phInput.onblur = (e) => {
                field.placeholder = e.target.value || undefined;
                this.callbacks.onChange();
            };
        }

        // Dismissal field properties
        const dismissalDefault = this.container.querySelector('#fpDismissalDefault');
        if (dismissalDefault) {
            dismissalDefault.onchange = (e) => {
                field.defaultWorkId = e.target.value ? Number(e.target.value) : undefined;
                this.callbacks.onChange();
            };
        }
        const dismissalHideHymn = this.container.querySelector('#fpDismissalHideHymn');
        if (dismissalHideHymn) {
            dismissalHideHymn.onchange = (e) => {
                field.hideHymnWhenInactive = e.target.checked;
                this.callbacks.onChange();
            };
        }
        const dismissalHideNote = this.container.querySelector('#fpDismissalHideNote');
        if (dismissalHideNote) {
            dismissalHideNote.onchange = (e) => {
                field.hideNoteWhenInactive = e.target.checked;
                this.callbacks.onChange();
            };
        }

        // Time-pair specific
        const pairIndexInput = this.container.querySelector('#fpPairIndex');
        if (pairIndexInput) {
            pairIndexInput.onchange = (e) => {
                field.pairIndex = parseInt(e.target.value) || 1;
                // Auto-update DB key placeholders
                const vonInput = this.container.querySelector('#fpDbKeyVon');
                const bisInput = this.container.querySelector('#fpDbKeyBis');
                if (vonInput) vonInput.placeholder = `ChoirVon${field.pairIndex}`;
                if (bisInput) bisInput.placeholder = `ChoirBis${field.pairIndex}`;
                this.callbacks.onChange();
            };
        }
        const dbKeyVonInput = this.container.querySelector('#fpDbKeyVon');
        if (dbKeyVonInput) {
            dbKeyVonInput.onblur = (e) => {
                field.dbKeyVon = e.target.value || undefined;
                this.callbacks.onChange();
            };
        }
        const dbKeyBisInput = this.container.querySelector('#fpDbKeyBis');
        if (dbKeyBisInput) {
            dbKeyBisInput.onblur = (e) => {
                field.dbKeyBis = e.target.value || undefined;
                this.callbacks.onChange();
            };
        }

        // Column buttons
        this.container.querySelectorAll('[data-col]').forEach(btn => {
            btn.onclick = () => {
                field.column = parseInt(btn.dataset.col);
                this.showFieldProps(fieldId);
                this.callbacks.onChange();
            };
        });

        // Admin Only toggle for behavior-button fields
        const adminCb = this.container.querySelector('#fpAdminOnly');
        if (adminCb) {
            adminCb.onchange = (e) => {
                const bName = field.behaviorName;
                const current = this.layout.behaviors || [];
                const idx = current.findIndex(b => (typeof b === 'string' ? b : b.name) === bName);
                if (idx !== -1) {
                    if (typeof current[idx] === 'string') current[idx] = { name: current[idx] };
                    if (e.target.checked) {
                        current[idx].adminOnly = true;
                    } else {
                        delete current[idx].adminOnly;
                    }
                }
                this.callbacks.onChange();
            };
        }

        // Email template dropdown for behavior-button fields
        this._bindEmailTemplateSelect(field.behaviorName);
    }

    // ============================================================
    // EMAIL TEMPLATE SECTION (for cantor-email / organist-email)
    // ============================================================

    _renderEmailTemplateSection(behaviorName) {
        if (behaviorName !== 'cantor-email' && behaviorName !== 'organist-email') return '';

        const emailType = behaviorName === 'cantor-email' ? 'cantor' : 'organist';
        const contextId = `${this.layout.prefix}_${emailType}`;
        const defaultTemplate = emailType; // 'cantor' or 'organist'
        const currentTemplate = configService.get(`email_context_${contextId}`, defaultTemplate);

        // Built-in templates
        const builtinOptions = [
            { id: 'cantor',   label: '\uD83D\uDCC4 PDF for Musicians' },
            { id: 'organist', label: '\uD83C\uDFB9 PDF for Organist' },
            { id: 'substitute', label: '\uD83D\uDD04 Substitute Request' },
            { id: 'room',       label: '\uD83C\uDFDB\uFE0F Room Reservation' },
            { id: 'schedule',   label: '\uD83D\uDCC5 Schedule Email' },
            { id: 'stipend',    label: '\uD83D\uDCB0 Stipend Statement' }
        ];

        // Custom templates
        let customOptions = [];
        try {
            const json = configService.get('email_custom_templates', '[]');
            const customs = JSON.parse(json);
            if (Array.isArray(customs)) {
                customOptions = customs.map(ct => ({
                    id: ct.id,
                    label: `\u2709\uFE0F ${ct.title}`
                }));
            }
        } catch { /* ignore */ }

        const allOptions = [...builtinOptions, ...customOptions];

        return `
            <div class="mb-props-divider"></div>
            <div class="mb-props-subheader">Email Settings</div>
            <div class="mb-props-group">
                <label class="mb-props-label">Template</label>
                <select class="mb-props-input" id="bpTemplateId">
                    ${allOptions.map(o =>
                        `<option value="${escapeHtml(o.id)}" ${o.id === currentTemplate ? 'selected' : ''}>${escapeHtml(o.label)}</option>`
                    ).join('')}
                </select>
            </div>
            <div class="mb-props-info" id="bpTemplateInfo" style="font-size:11px;margin-top:2px;">
                Which email template this button uses at runtime.
            </div>
        `;
    }

    _bindEmailTemplateSelect(behaviorName) {
        if (behaviorName !== 'cantor-email' && behaviorName !== 'organist-email') return;

        const tmplSelect = this.container.querySelector('#bpTemplateId');
        if (!tmplSelect) return;

        tmplSelect.onchange = async (e) => {
            const emailType = behaviorName === 'cantor-email' ? 'cantor' : 'organist';
            const contextId = `${this.layout.prefix}_${emailType}`;
            const configKey = `email_context_${contextId}`;
            const newVal = e.target.value;

            let success;
            const allConfigs = configService.getAll();
            if (allConfigs.some(c => c.key === configKey)) {
                success = await configService.set(configKey, newVal);
            } else {
                success = await configService.create({
                    key: configKey,
                    value: newVal,
                    type: 'text',
                    category: 'emails',
                    label: `Email Context: ${this.layout.modalTitle || this.layout.prefix}`,
                    description: `Template mapping for ${contextId} emails`
                });
            }

            const infoEl = this.container.querySelector('#bpTemplateInfo');
            if (infoEl) {
                infoEl.textContent = success ? 'Saved!' : 'Failed to save';
                infoEl.classList.toggle('mb-props-info-success', !!success);
                infoEl.classList.toggle('mb-props-info-error', !success);
                setTimeout(() => {
                    infoEl.textContent = 'Which email template this button uses at runtime.';
                    infoEl.classList.remove('mb-props-info-success', 'mb-props-info-error');
                }, 2000);
            }
        };
    }

    // ============================================================
    // BEHAVIOR BUTTON PROPERTIES (header/footer)
    // ============================================================

    showBehaviorProps(behaviorName) {
        const behaviors = this.layout.behaviors || [];
        const entry = behaviors.find(b => (typeof b === 'object' ? b.name : b) === behaviorName);
        if (!entry) return this.showModalProps();

        const allBehaviors = getAvailableBehaviors();
        const bDef = allBehaviors.find(b => b.name === behaviorName);
        const label = bDef?.label || behaviorName;
        const isObj = typeof entry === 'object';
        const position = isObj ? (entry.position || bDef?.defaultPosition || 'footer') : (bDef?.defaultPosition || 'footer');
        const adminOnly = isObj && entry.adminOnly ? true : false;
        const params = isObj ? (entry.params || {}) : {};

        // Behavior-specific settings
        const isChoirMs = behaviorName === 'choir-multiselect';
        const showWarmUp = isChoirMs ? (params.showWarmUp !== false) : false;

        this.container.innerHTML = `
            <div class="mb-props-header">Button: ${escapeHtml(label)}</div>

            <div class="mb-props-group">
                <label class="mb-props-label">Behavior</label>
                <input type="text" class="mb-props-input" value="${escapeHtml(behaviorName)}" readonly disabled />
            </div>

            <div class="mb-props-group">
                <label class="mb-props-label">Position</label>
                <div class="mb-props-btn-group">
                    <button class="mb-props-btn ${position === 'header' ? 'active' : ''}" data-pos="header">Header</button>
                    <button class="mb-props-btn ${position === 'footer' ? 'active' : ''}" data-pos="footer">Footer</button>
                </div>
            </div>

            <div class="mb-props-divider"></div>

            <label class="mb-props-checkbox">
                <input type="checkbox" id="bpAdminOnly" ${adminOnly ? 'checked' : ''} />
                <span>Admin Only</span>
            </label>
            <div class="mb-props-info" style="font-size:11px;margin-top:2px;">
                When enabled, only admins can see this button at runtime.
            </div>

            ${this._renderEmailTemplateSection(behaviorName)}

            ${isChoirMs ? `
                <div class="mb-props-divider"></div>
                <div class="mb-props-subheader">Choir Options</div>
                <label class="mb-props-checkbox">
                    <input type="checkbox" id="bpShowWarmUp" ${showWarmUp ? 'checked' : ''} />
                    <span>Show Warm-Up</span>
                </label>
                <div class="mb-props-info" style="font-size:11px;margin-top:2px;">
                    Show the Warm-Up time field next to the choir selector.
                </div>
            ` : ''}
        `;

        // Position buttons
        this.container.querySelectorAll('[data-pos]').forEach(btn => {
            btn.onclick = () => {
                const newPos = btn.dataset.pos;
                const idx = behaviors.findIndex(b => (typeof b === 'string' ? b : b.name) === behaviorName);
                if (idx !== -1) {
                    if (typeof behaviors[idx] === 'string') behaviors[idx] = { name: behaviors[idx] };
                    behaviors[idx].position = newPos;
                }
                this.callbacks.onChange();
                this.showBehaviorProps(behaviorName);
            };
        });

        // Admin Only toggle
        const adminCb = this.container.querySelector('#bpAdminOnly');
        if (adminCb) {
            adminCb.onchange = (e) => {
                const idx = behaviors.findIndex(b => (typeof b === 'string' ? b : b.name) === behaviorName);
                if (idx !== -1) {
                    if (typeof behaviors[idx] === 'string') behaviors[idx] = { name: behaviors[idx] };
                    if (e.target.checked) {
                        behaviors[idx].adminOnly = true;
                    } else {
                        delete behaviors[idx].adminOnly;
                    }
                }
                this.callbacks.onChange();
            };
        }

        // Email template dropdown
        this._bindEmailTemplateSelect(behaviorName);

        // Show Warm-Up toggle (choir-multiselect only)
        const warmUpCb = this.container.querySelector('#bpShowWarmUp');
        if (warmUpCb) {
            warmUpCb.onchange = (e) => {
                const idx = behaviors.findIndex(b => (typeof b === 'string' ? b : b.name) === behaviorName);
                if (idx !== -1) {
                    if (typeof behaviors[idx] === 'string') behaviors[idx] = { name: behaviors[idx] };
                    if (!behaviors[idx].params) behaviors[idx].params = {};
                    if (e.target.checked) {
                        delete behaviors[idx].params.showWarmUp;
                    } else {
                        behaviors[idx].params.showWarmUp = false;
                    }
                }
                this.callbacks.onChange();
            };
        }
    }

    // ============================================================
    // DOCUMENTS PROPERTIES (archive)
    // ============================================================

    async showDocumentsProps() {
        const types = this.layout.allowedFileTypes || [];
        const singleTypes = new Set(this.layout.singleUploadTypes || []);

        // Load FileTypes from Ninox (single source of truth for file categories)
        let fileTypesFromDb = (dataService.get('FileTypes') || []).map(ft => ft.Type).filter(Boolean);
        if (fileTypesFromDb.length === 0) {
            try {
                const loaded = await dataService.load('FileTypes') || [];
                fileTypesFromDb = loaded.map(ft => ft.Type).filter(Boolean);
            } catch (e) { /* ignore */ }
        }
        const KNOWN_CATEGORIES = fileTypesFromDb;

        const categoriesHtml = types.map((t, i) => `
            <div class="mb-doc-cat-row${i === 0 ? ' mb-doc-cat-default' : ''}" data-index="${i}" draggable="true">
                <span class="mb-doc-cat-drag" title="Drag to reorder">&#9776;</span>
                <span class="mb-doc-cat-name">${escapeHtml(t)}</span>
                ${i === 0 ? '<span class="mb-doc-cat-badge">Default</span>' : ''}
                <label class="mb-doc-cat-single" title="Only allow one upload per category">
                    <input type="checkbox" data-action="toggle-single" data-cat="${escapeHtml(t)}" ${singleTypes.has(t) ? 'checked' : ''} />
                    <span>1x</span>
                </label>
                <button class="mb-doc-cat-del" data-action="remove-cat" data-index="${i}" title="Remove">&times;</button>
            </div>
        `).join('');

        // Suggest categories not yet added
        const unusedCategories = KNOWN_CATEGORIES.filter(c => !types.includes(c));

        this.container.innerHTML = `
            <div class="mb-props-header">&#128196; Documents</div>

            <div class="mb-props-group">
                <label class="mb-props-label">File Categories</label>
                <div class="mb-props-info" style="font-size:10px;margin-bottom:6px;">
                    Drag to reorder. First entry = default upload type. "1x" = single file only.
                </div>
                <div class="mb-doc-cat-list" id="docCatList">
                    ${categoriesHtml || '<div class="mb-doc-cat-empty">No categories added yet</div>'}
                </div>
            </div>

            <div class="mb-props-group">
                <label class="mb-props-label">Add Category</label>
                <div class="mb-doc-add-row">
                    <select id="docCatSelect" class="mb-props-input" style="flex:1;">
                        <option value="">-- Select --</option>
                        ${unusedCategories.map(c => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('')}
                        <option value="__custom__">Custom...</option>
                    </select>
                    <button class="mb-btn mb-btn-primary mb-doc-add-btn" id="docCatAdd">+</button>
                </div>
                <input type="text" class="mb-props-input" id="docCatCustom" placeholder="Custom category name" style="display:none;margin-top:4px;" />
            </div>
        `;

        // Toggle custom input
        const selectEl = this.container.querySelector('#docCatSelect');
        const customEl = this.container.querySelector('#docCatCustom');
        selectEl.onchange = () => {
            customEl.style.display = selectEl.value === '__custom__' ? '' : 'none';
        };

        // Add category
        this.container.querySelector('#docCatAdd').onclick = async () => {
            let name = selectEl.value;
            if (name === '__custom__') {
                name = customEl.value.trim();
                if (!name) return;
            }
            if (!name || name === '') return;
            // Create FileTypes entry in Ninox if it doesn't exist yet
            const existingFT = (dataService.get('FileTypes') || []).find(ft => ft.Type === name);
            if (!existingFT) {
                try {
                    await dataService.create('FileTypes', { Type: name });
                } catch (e) {
                    console.error('[ModalBuilder] Failed to create FileType:', e);
                }
            }
            if (!this.layout.allowedFileTypes) this.layout.allowedFileTypes = [];
            if (this.layout.allowedFileTypes.includes(name)) return;
            this.layout.allowedFileTypes.push(name);
            this.callbacks.onChange();
            this.showDocumentsProps();
        };

        // Remove category
        this.container.querySelectorAll('[data-action="remove-cat"]').forEach(btn => {
            btn.onclick = () => {
                const idx = parseInt(btn.dataset.index);
                const removed = this.layout.allowedFileTypes.splice(idx, 1)[0];
                if (this.layout.singleUploadTypes) {
                    this.layout.singleUploadTypes = this.layout.singleUploadTypes.filter(t => t !== removed);
                }
                this.callbacks.onChange();
                this.showDocumentsProps();
            };
        });

        // Toggle single upload
        this.container.querySelectorAll('[data-action="toggle-single"]').forEach(cb => {
            cb.onchange = () => {
                if (!this.layout.singleUploadTypes) this.layout.singleUploadTypes = [];
                const cat = cb.dataset.cat;
                if (cb.checked) {
                    if (!this.layout.singleUploadTypes.includes(cat)) {
                        this.layout.singleUploadTypes.push(cat);
                    }
                } else {
                    this.layout.singleUploadTypes = this.layout.singleUploadTypes.filter(t => t !== cat);
                }
                this.callbacks.onChange();
            };
        });

        // Drag-to-reorder categories
        const catList = this.container.querySelector('#docCatList');
        let dragIdx = null;

        catList.querySelectorAll('.mb-doc-cat-row').forEach(row => {
            row.addEventListener('dragstart', (e) => {
                dragIdx = parseInt(row.dataset.index);
                row.classList.add('mb-doc-cat-dragging');
                e.dataTransfer.effectAllowed = 'move';
            });
            row.addEventListener('dragend', () => {
                row.classList.remove('mb-doc-cat-dragging');
                dragIdx = null;
            });
            row.addEventListener('dragover', (e) => {
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                row.classList.add('mb-doc-cat-dragover');
            });
            row.addEventListener('dragleave', () => {
                row.classList.remove('mb-doc-cat-dragover');
            });
            row.addEventListener('drop', (e) => {
                e.preventDefault();
                row.classList.remove('mb-doc-cat-dragover');
                const dropIdx = parseInt(row.dataset.index);
                if (dragIdx === null || dragIdx === dropIdx) return;
                const arr = this.layout.allowedFileTypes;
                const [moved] = arr.splice(dragIdx, 1);
                arr.splice(dropIdx, 0, moved);
                this.callbacks.onChange();
                this.showDocumentsProps();
            });
        });
    }
}
