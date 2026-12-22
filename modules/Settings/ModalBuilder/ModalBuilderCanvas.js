/**
 * /modules/Settings/ModalBuilder/ModalBuilderCanvas.js
 * Canvas with sections and drop zones for fields.
 * Uses SortableJS for drag & drop.
 */

import { MUSIC_FIELD_REGISTRY } from '/src/core/MusicFieldRegistry.js';
import { getAvailableBehaviors } from '/src/core/ModalBehaviors.js';
import { ARCHIVE_FIELD_TYPES, ARCHIVE_DB_KEYS } from './ModalBuilderPalette.js';
import { escapeHtml } from '/src/core/utils.js';

let Sortable = null;

async function loadSortable() {
    if (Sortable) return Sortable;
    // Load as a script tag since SortableJS is UMD
    if (window.Sortable) {
        Sortable = window.Sortable;
        return Sortable;
    }
    return new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = '/src/vendor/Sortable.min.js';
        script.onload = () => { Sortable = window.Sortable; resolve(Sortable); };
        script.onerror = reject;
        document.head.appendChild(script);
    });
}

export class ModalBuilderCanvas {
    constructor(container, layout, callbacks) {
        this.container = container;
        this.layout = layout;
        this.callbacks = callbacks;
        this.mode = callbacks.mode || layout.mode || 'service';
        this.sortableInstances = [];
        this.sectionSortable = null;
        this.selectedFieldId = null;
        this.selectedSectionId = null;
        this.selectedBehaviorName = null;

        this.init();
    }

    async init() {
        await loadSortable();
        this.render();
    }

    setLayout(layout) {
        this.layout = layout;
    }

    rerender() {
        this.destroy();
        this.render();
    }

    destroy() {
        this.sortableInstances.forEach(s => s.destroy());
        this.sortableInstances = [];
        if (this.sectionSortable) {
            this.sectionSortable.destroy();
            this.sectionSortable = null;
        }
    }

    _hasBehavior(name) {
        return (this.layout.behaviors || []).some(b => (typeof b === 'string' ? b : b.name) === name);
    }

    render() {
        const isArchive = this.mode === 'archive';

        // Toggle archive class on container for CSS
        this.container.classList.toggle('mb-canvas-archive', isArchive);

        if (isArchive) {
            this._renderArchive();
        } else {
            this._renderService();
        }

        // Add section button
        this.container.querySelector('#mbAddSection').onclick = () => this.addSection();

        // Click handlers for sections and fields
        this.container.addEventListener('click', (e) => this.handleClick(e));

        // HTML5 drop zones for palette items
        this.initDropZones();

        // Initialize SortableJS
        this.initSortable();

        if (!isArchive) {
            // Column width resizers (service mode only)
            this.initColumnResizers();
            // Header/footer drop zones for behavior buttons
            this.initHeaderFooterDropZones();
        }
    }

    _renderService() {
        const allSections = this.layout.sections || [];
        const hasReadings = this._hasBehavior('readings-section');

        // Clean up sec_readings when behavior is unchecked and section is empty
        if (!hasReadings) {
            const rIdx = allSections.findIndex(s => s.id === 'sec_readings');
            if (rIdx !== -1 && (!allSections[rIdx].fields || allSections[rIdx].fields.length === 0)) {
                allSections.splice(rIdx, 1);
            }
        }

        // Hide readings-extra section from main canvas (it lives in sidebar)
        const visibleSections = hasReadings
            ? allSections.filter(s => s.id !== 'sec_readings')
            : allSections;

        const sectionsHtml = `
            <div class="mb-canvas-inner" id="mbCanvasSections">
                ${visibleSections.map((sec, i) => this.renderSection(sec, i)).join('')}
            </div>
            <button class="mb-add-section-btn" id="mbAddSection">+ Add Section</button>
        `;

        this.container.innerHTML = `
            ${this.renderModalHeader()}
            ${this.renderOptionsBar()}
            ${hasReadings ? `
                <div class="mb-canvas-readings-grid">
                    <div class="mb-canvas-readings-left">
                        ${sectionsHtml}
                    </div>
                    ${this.renderMockReadingsSidebar()}
                </div>
            ` : sectionsHtml}
            ${this.renderModalFooter()}
        `;
    }

    _renderArchive() {
        const allSections = this.layout.sections || [];
        const isHymnTune  = String(this.layout.categoryId) === '4';

        const sectionsHtml = `
            <div class="mb-canvas-inner" id="mbCanvasSections">
                ${allSections.map((sec, i) => this.renderArchiveSection(sec, i)).join('')}
            </div>
            <button class="mb-add-section-btn" id="mbAddSection">+ Add Section</button>
        `;

        this.container.innerHTML = `
            ${this.renderArchiveHeader()}
            <div class="mb-archive-layout">
                <div class="mb-archive-left">
                    ${sectionsHtml}
                    ${isHymnTune ? this.renderHymnalTableMock() : ''}
                    ${isHymnTune ? '' : this.renderArchiveDocumentsPanel()}
                </div>
                ${this.renderArchiveRightPanel()}
            </div>
            ${this.renderArchiveFooter()}
        `;
    }

    /**
     * Platzhalter der Hymnal-Tabelle einer HymnTune (nur Anzeige).
     * Spiegelt die Laufzeit (ModalLayoutRenderer, sameHymnEntries): der Eintrag selbst zuerst,
     * dann alle HymnTunes mit gleicher Tune UND gleichem Titel — kein Master/Edition-Modell mehr.
     */
    renderHymnalTableMock() {
        return `
            <div class="mb-hymnal-mock">
                <table class="mb-hymnal-mock-table">
                    <thead>
                        <tr><th>Hymnal</th><th>#</th><th>Tune</th><th>Key</th><th>Scores</th></tr>
                    </thead>
                    <tbody>
                        <tr>
                            <td>Gather 3</td>
                            <td>615</td>
                            <td class="mb-hymnal-mock-muted">GROSSER GOTT</td>
                            <td>F Major</td>
                            <td><span class="mb-hymnal-mock-badge">View 2</span></td>
                        </tr>
                        <tr>
                            <td>Hymnal 1982</td>
                            <td>366</td>
                            <td class="mb-hymnal-mock-muted">GROSSER GOTT</td>
                            <td>E&#9837; Major</td>
                            <td class="mb-hymnal-mock-muted">&mdash;</td>
                        </tr>
                    </tbody>
                </table>
                <div class="mb-hymnal-mock-label">
                    Hymnals &mdash; this entry first, then all hymn tunes with the same tune and title
                </div>
            </div>
        `;
    }

    renderSection(section, index) {
        if (section.flow === 'row') return this.renderFlowSection(section, index);

        const columns = section.columns || 1;
        const fields = section.fields || [];

        // Group fields by column
        const columnGroups = [];
        for (let i = 0; i < columns; i++) columnGroups.push([]);
        fields.forEach(f => {
            const col = Math.min(f.column || 0, columns - 1);
            columnGroups[col].push(f);
        });

        const colsHtml = columnGroups.map((colFields, colIdx) => `
            <div class="mb-canvas-column" data-column="${colIdx}" data-section="${section.id}">
                ${colFields.map(f => this.renderField(f)).join('')}
                <div class="mb-drop-placeholder">Drop field here</div>
            </div>
        `).join('');

        // Custom column widths
        const widths = section.columnWidths && section.columnWidths.length === columns
            ? section.columnWidths : null;
        const gridStyle = widths
            ? `style="grid-template-columns: ${widths.map(w => w + '%').join(' ')};"`
            : '';

        // Resizer handles between columns (positioned via JS in positionResizers)
        let resizersHtml = '';
        if (columns > 1) {
            for (let i = 0; i < columns - 1; i++) {
                resizersHtml += `<div class="mb-col-resizer" data-section="${section.id}" data-col-index="${i}"></div>`;
            }
        }

        const isSelected = this.selectedSectionId === section.id;

        return `
            <div class="mb-canvas-section ${isSelected ? 'selected' : ''}"
                 data-section-id="${section.id}" data-section-index="${index}">
                <div class="mb-section-header">
                    <span class="mb-section-drag-handle" title="Drag to reorder">&#9776;</span>
                    <span class="mb-section-title" data-action="select-section">${escapeHtml(section.title || 'Untitled Section')}</span>
                    <div class="mb-section-controls">
                        <span class="mb-section-cols-label">Cols:</span>
                        ${[1, 2, 3].map(n => `
                            <button class="mb-col-btn ${columns === n ? 'active' : ''}"
                                    data-action="set-cols" data-cols="${n}" data-section="${section.id}">${n}</button>
                        `).join('')}
                        <button class="mb-section-delete" data-action="delete-section" data-section="${section.id}" title="Delete Section">&#128465;</button>
                    </div>
                </div>
                <div class="mb-section-body-wrap">
                    <div class="mb-section-body mb-grid-${columns}" ${gridStyle}>
                        ${colsHtml}
                    </div>
                    ${resizersHtml}
                </div>
            </div>
        `;
    }

    // Row-flow section: EINE geordnete Liste, die als Grid zeilenweise links→rechts
    // umbricht (Service-Ablauf). Sortable ordnet das eine fields-Array um; alle Felder
    // haben column:0, sodass handleFieldReorder/-Move sie als eine Gruppe behandeln.
    renderFlowSection(section, index) {
        const columns = section.columns || 2;
        const fields = section.fields || [];
        const isSelected = this.selectedSectionId === section.id;

        const fieldsHtml = fields.map(f => this.renderField(f)).join('');

        return `
            <div class="mb-canvas-section ${isSelected ? 'selected' : ''}"
                 data-section-id="${section.id}" data-section-index="${index}">
                <div class="mb-section-header">
                    <span class="mb-section-drag-handle" title="Drag to reorder">&#9776;</span>
                    <span class="mb-section-title" data-action="select-section">${escapeHtml(section.title || 'Untitled Section')}</span>
                    <div class="mb-section-controls">
                        <span class="mb-flow-badge" title="Row flow: left→right, then next row">&#8631; Flow</span>
                        <button class="mb-section-delete" data-action="delete-section" data-section="${section.id}" title="Delete Section">&#128465;</button>
                    </div>
                </div>
                <div class="mb-section-body-wrap">
                    <div class="mb-canvas-column mb-flow-fields" data-column="0" data-section="${section.id}"
                         style="grid-template-columns: repeat(${columns}, 1fr);">
                        ${fieldsHtml}
                        <div class="mb-drop-placeholder">Drop field here</div>
                    </div>
                </div>
            </div>
        `;
    }

    renderField(field, gridSpan) {
        const label = field.label || (field.registryKey && MUSIC_FIELD_REGISTRY[field.registryKey]?.label) || field.id;
        const typeIcon = this.getFieldTypeIcon(field.type);
        const isSelected = this.selectedFieldId === field.id;
        const spanStyle = gridSpan ? ` style="grid-column:span ${gridSpan}"` : '';

        // Behavior button
        if (field.type === 'behavior-button') {
            const mockBtnHtml = this.renderMockButton(field.behaviorName);
            return `
                <div class="mb-canvas-field mb-canvas-behavior-btn ${isSelected ? 'selected' : ''}"${spanStyle}
                     data-field-id="${field.id}" data-field-type="behavior-button"
                     data-behavior-name="${escapeHtml(field.behaviorName || '')}">
                    ${mockBtnHtml || `<span class="mb-mock-btn">${escapeHtml(label)}</span>`}
                    <button class="mb-field-delete" data-action="delete-field" data-field="${field.id}" title="Remove">&times;</button>
                </div>
            `;
        }

        // Time pair shows Von – Bis badge
        if (field.type === 'time-pair') {
            return `
                <div class="mb-canvas-field ${isSelected ? 'selected' : ''}"${spanStyle}
                     data-field-id="${field.id}" data-field-type="time-pair">
                    <span class="mb-field-icon">&#9201;</span>
                    <span class="mb-field-label">${escapeHtml(label)}</span>
                    <span class="mb-field-type-badge">From &ndash; To</span>
                    <button class="mb-field-delete" data-action="delete-field" data-field="${field.id}" title="Remove">&times;</button>
                </div>
            `;
        }

        // Spacer shows visual height
        if (field.type === 'spacer') {
            const h = field.height || 56;
            // Scale spacer to canvas proportions (~0.6x) so it matches field heights visually
            const canvasH = Math.max(Math.round(h * 0.7), 16);
            return `
                <div class="mb-canvas-field mb-canvas-spacer ${isSelected ? 'selected' : ''}"${spanStyle}
                     data-field-id="${field.id}" data-field-type="spacer"
                     style="height:${canvasH}px">
                    <span class="mb-spacer-label">&#8597; ${h}px</span>
                    <button class="mb-field-delete" data-action="delete-field" data-field="${field.id}" title="Remove">&times;</button>
                </div>
            `;
        }

        // Textarea shows height in canvas (scaled)
        if (field.type === 'textarea' && field.height) {
            const taCanvasH = Math.max(Math.round(field.height * 0.5), 32);
            const hiddenBadge = field.hideLabel ? ' <span class="mb-field-hidden-label" title="Label hidden"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><line x1="1" y1="1" x2="23" y2="23"/></svg></span>' : '';
            return `
                <div class="mb-canvas-field mb-canvas-textarea ${isSelected ? 'selected' : ''}"${spanStyle}
                     data-field-id="${field.id}" data-field-type="textarea"
                     style="min-height:${taCanvasH}px">
                    <span class="mb-field-icon">${typeIcon}</span>
                    <span class="mb-field-label">${escapeHtml(label)}${hiddenBadge}</span>
                    <span class="mb-field-type-badge">${field.height}px</span>
                    <button class="mb-field-delete" data-action="delete-field" data-field="${field.id}" title="Remove">&times;</button>
                </div>
            `;
        }

        const hiddenLabelBadge = (field.type === 'text' || field.type === 'textarea') && field.hideLabel
            ? ' <span class="mb-field-hidden-label" title="Label hidden"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><line x1="1" y1="1" x2="23" y2="23"/></svg></span>' : '';

        return `
            <div class="mb-canvas-field ${isSelected ? 'selected' : ''}"${spanStyle}
                 data-field-id="${field.id}" data-field-type="${field.type}">
                <span class="mb-field-icon">${typeIcon}</span>
                <span class="mb-field-label">${escapeHtml(label)}${hiddenLabelBadge}</span>
                <span class="mb-field-type-badge">${field.type}</span>
                <button class="mb-field-delete" data-action="delete-field" data-field="${field.id}" title="Remove">&times;</button>
            </div>
        `;
    }

    getFieldTypeIcon(type) {
        const icons = {
            'music-select': '&#127925;',
            'text': '&#128221;',
            'textarea': '&#128196;',
            'checkbox': '&#9745;',
            'select': '&#128203;',
            'time': '&#128339;',
            'time-pair': '&#9201;',
            'readonly': '&#128274;',
            'spacer': '&#8597;',
            'archive-title': '\u{1F4DD}',
            'archive-composer': '\u{1F3B5}',
            'archive-divider': '\u2014',
            'archive-key': '\u{1F3B9}',
            'archive-difficulty': '\u{1F4CA}',
            'archive-duration': '\u{23F1}',
            'archive-hymnal': '\u{1F4D6}',
            'archive-hymnal-number': '#',
            'archive-tune': '\u{1F3B6}',
            'archive-language': '\u{1F310}',
            'archive-instrumentation': '\u{1F3BB}',
            'archive-jahreskreis': '\u{1F4C5}',
            'archive-verses': '\u{1F4DC}',
            'archive-alleluia-refrain': '\u{1F3BC}'
        };
        return icons[type] || '&#9679;';
    }

    // ============================================================
    // MODAL HEADER / FOOTER PREVIEW
    // ============================================================

    renderMockReadingsSidebar() {
        // Ensure readings section exists in layout
        this._ensureReadingsSection();
        const readingsSection = this.layout.sections.find(s => s.id === 'sec_readings');
        const extraFields = readingsSection ? (readingsSection.fields || []) : [];

        return `
            <div class="mb-mock-readings-sidebar">
                <div class="mb-mock-readings-header">
                    <span class="mb-mock-readings-header-icon">&#128214;</span>
                    <span class="mb-mock-readings-title">Readings</span>
                </div>
                <div class="mb-mock-readings-body">
                    <div class="mb-mock-readings-field">
                        <span class="mb-mock-readings-label">1st Reading</span>
                        <span class="mb-mock-readings-input"></span>
                    </div>
                    <div class="mb-mock-readings-field">
                        <span class="mb-mock-readings-label">2nd Reading</span>
                        <span class="mb-mock-readings-input"></span>
                    </div>
                    <div class="mb-mock-readings-field">
                        <span class="mb-mock-readings-label">Gospel</span>
                        <span class="mb-mock-readings-input"></span>
                    </div>
                    <div class="mb-mock-readings-field">
                        <span class="mb-mock-readings-label">Psalm Text</span>
                        <span class="mb-mock-readings-input"></span>
                    </div>
                    <div class="mb-mock-readings-field">
                        <span class="mb-mock-readings-label">Reading Number</span>
                        <span class="mb-mock-readings-input editable"></span>
                    </div>
                    <div class="mb-mock-readings-field">
                        <span class="mb-mock-readings-label">Gospel Verse</span>
                        <span class="mb-mock-readings-input"></span>
                    </div>
                    <span class="mb-mock-btn mb-bfb-amber mb-mock-readings-usccb">&#128214; Readings (USCCB)</span>

                    ${extraFields.length > 0 ? `<div class="mb-readings-extra-title">Extra Fields</div>` : ''}
                    <div class="mb-readings-drop-column mb-canvas-column" data-column="0" data-section="sec_readings">
                        ${extraFields.map(f => this.renderField(f)).join('')}
                        <div class="mb-drop-placeholder">Drop field here</div>
                    </div>
                </div>
            </div>
        `;
    }

    _ensureReadingsSection() {
        if (!this.layout.sections) this.layout.sections = [];
        let sec = this.layout.sections.find(s => s.id === 'sec_readings');
        if (!sec) {
            sec = {
                id: 'sec_readings',
                title: 'Readings Extra',
                columns: 1,
                collapsible: false,
                isReadingsSidebar: true,
                fields: []
            };
            this.layout.sections.push(sec);
        }
        return sec;
    }

    renderOptionsBar() {
        const behaviors = this.layout.behaviors || [];
        const hasBehavior = (name) => behaviors.some(b => (typeof b === 'string' ? b : b.name) === name);

        const items = [];
        if (hasBehavior('time-validation')) {
            items.push(`
                <div class="mb-mock-options-item">
                    <span class="mb-mock-options-badge">&#9201; Time Validation</span>
                </div>
            `);
        }

        if (items.length === 0) return '';

        return `
            <div class="mb-mock-options-bar">
                ${items.join('')}
            </div>
        `;
    }

    renderModalHeader() {
        const title = this.layout.modalTitle || 'Service Details';
        const behaviorEntries = this.layout.behaviors || [];
        const availBehaviors = getAvailableBehaviors();
        const inlineBehaviors = this._getInlineBehaviors();

        const headerBtns = [];
        for (const entry of behaviorEntries) {
            const name = typeof entry === 'string' ? entry : entry.name;
            const bDef = availBehaviors.find(b => b.name === name);
            if (!bDef?.hasButton) continue;
            if (inlineBehaviors.has(name)) continue;
            const position = typeof entry === 'string'
                ? (bDef.defaultPosition || 'footer')
                : (entry.position || bDef.defaultPosition || 'footer');
            if (position !== 'header') continue;
            headerBtns.push(`
                <div class="mb-hf-behavior" data-behavior-name="${escapeHtml(name)}">
                    ${this.renderMockButton(name)}
                    <button class="mb-hf-btn-delete" data-action="delete-hf-behavior" data-behavior="${escapeHtml(name)}" title="Remove">&times;</button>
                </div>
            `);
        }

        return `
            <div class="mb-mock-header" data-drop-target="header">
                <div class="mb-mock-header-info">
                    <span class="mb-mock-date">Monday, January 15, 2025</span>
                    <span class="mb-mock-sep">&bull;</span>
                    <span class="mb-mock-time">9:30 AM</span>
                    <span class="mb-mock-sep">&bull;</span>
                    <span class="mb-mock-title">${escapeHtml(title)}</span>
                </div>
                <div class="mb-mock-header-btns">
                    ${headerBtns.join('')}
                    <div class="mb-hf-drop-hint">Drop button here</div>
                </div>
            </div>
        `;
    }

    renderModalFooter() {
        const behaviorEntries = this.layout.behaviors || [];
        const availBehaviors = getAvailableBehaviors();
        const inlineBehaviors = this._getInlineBehaviors();

        const leftBtns = [];
        for (const entry of behaviorEntries) {
            const name = typeof entry === 'string' ? entry : entry.name;
            const bDef = availBehaviors.find(b => b.name === name);
            if (!bDef?.hasButton) continue;
            if (inlineBehaviors.has(name)) continue;
            const position = typeof entry === 'string'
                ? (bDef.defaultPosition || 'footer')
                : (entry.position || bDef.defaultPosition || 'footer');
            if (position !== 'footer') continue;
            leftBtns.push(`
                <div class="mb-hf-behavior" data-behavior-name="${escapeHtml(name)}">
                    ${this.renderMockButton(name)}
                    <button class="mb-hf-btn-delete" data-action="delete-hf-behavior" data-behavior="${escapeHtml(name)}" title="Remove">&times;</button>
                </div>
            `);
        }

        return `
            <div class="mb-mock-footer" data-drop-target="footer">
                <div class="mb-mock-footer-left">
                    ${leftBtns.join('')}
                    <div class="mb-hf-drop-hint">Drop button here</div>
                </div>
                <div class="mb-mock-footer-right">
                    <span class="mb-mock-btn mb-mock-ghost">Cancel</span>
                    <span class="mb-mock-btn mb-mock-primary">Save &amp; Close</span>
                </div>
            </div>
        `;
    }

    // ============================================================
    // ARCHIVE MODE: HEADER / FOOTER / SECTIONS / RIGHT PANEL
    // ============================================================

    renderArchiveHeader() {
        const title = this.layout.modalTitle || 'Archive Detail';
        const gradient = this.layout.headerGradient || '#1e3a5f, #2d5a87';
        const showPrintLabel = this._hasBehavior('archive-print-label');

        return `
            <div class="mb-archive-header" style="background:linear-gradient(135deg, ${gradient});">
                <span class="mb-archive-badge">${escapeHtml(this.layout.badge || title)}</span>
                <span class="mb-archive-title">Sample Title</span>
                <div class="mb-archive-header-btns">
                    ${showPrintLabel ? '<span class="mb-archive-hdr-btn" title="Print Label">&#127991;&#65039;</span>' : ''}
                    <span class="mb-archive-hdr-btn" title="Edit">&#9999;&#65039;</span>
                    <span class="mb-archive-hdr-btn mb-archive-hdr-btn-del" title="Delete">&#128465;&#65039;</span>
                    <span class="mb-archive-hdr-btn mb-archive-hdr-btn-close" title="Close">&times;</span>
                </div>
            </div>
        `;
    }

    renderArchiveFooter() {
        return `
            <div class="mb-archive-footer">
                <div class="mb-archive-footer-right">
                    <span class="mb-mock-btn mb-mock-ghost">Cancel</span>
                    <span class="mb-mock-btn mb-mock-primary">Save &amp; Close</span>
                </div>
            </div>
        `;
    }

    renderArchiveRightPanel() {
        const hasLinks = this._hasBehavior('archive-links');
        const hasTags = this._hasBehavior('archive-tags');
        const hasPreferred = this._hasBehavior('archive-preferred');
        const hasArchive = this._hasBehavior('archive-archived');

        return `
            <div class="mb-archive-right">
                ${hasLinks ? `<div class="mb-archive-mock-panel">
                    <div class="mb-archive-mock-panel-header">&#128279; Links</div>
                    <div class="mb-archive-mock-panel-body">
                        <span class="mb-archive-mock-link">&#9654; youtube.com</span>
                        <span class="mb-archive-mock-link">&#8599; imslp.org</span>
                        <span class="mb-archive-mock-link-add">+ Add Link</span>
                    </div>
                </div>` : ''}
                ${hasTags ? `<div class="mb-archive-mock-panel">
                    <div class="mb-archive-mock-panel-header">&#127991; Tags</div>
                    <div class="mb-archive-mock-panel-body mb-archive-mock-tags">
                        <span class="mb-archive-mock-tag active">Advent</span>
                        <span class="mb-archive-mock-tag">Christmas</span>
                        <span class="mb-archive-mock-tag">Lent</span>
                        <span class="mb-archive-mock-tag active">Easter</span>
                        <span class="mb-archive-mock-tag">Ordinary</span>
                    </div>
                </div>` : ''}
                ${hasPreferred ? `<div class="mb-archive-mock-panel">
                    <div class="mb-archive-mock-panel-header">&#11088; Preferred</div>
                    <div class="mb-archive-mock-panel-body">
                        <label style="display:flex;align-items:center;gap:6px;cursor:default;">
                            <input type="checkbox" checked disabled /> Mark as Preferred
                        </label>
                    </div>
                </div>` : ''}
                ${hasArchive ? `<div class="mb-archive-mock-panel">
                    <div class="mb-archive-mock-panel-header">&#128230; Archive</div>
                    <div class="mb-archive-mock-panel-body">
                        <label style="display:flex;align-items:center;gap:6px;cursor:default;">
                            <input type="checkbox" checked disabled /> Archived
                        </label>
                        <div class="mb-archive-mock-textarea" style="margin-top:6px;">Where: Schrank 3, Ordner B</div>
                    </div>
                </div>` : ''}
            </div>
        `;
    }

    renderArchiveDocumentsPanel() {
        const hasDocs = this._hasBehavior('archive-documents');
        if (!hasDocs) return '';

        return `
            <div class="mb-archive-mock-panel mb-archive-docs-panel" data-action="select-documents">
                <div class="mb-archive-mock-panel-header">&#128196; Documents</div>
                <div class="mb-archive-mock-panel-body mb-archive-docs-body">
                    <span class="mb-archive-mock-btn">&#128228; Upload</span>
                    <span class="mb-archive-mock-btn">&#128065; View (3)</span>
                </div>
            </div>
        `;
    }

    renderArchiveSection(section, index) {
        const fields = section.fields || [];
        const isSelected = this.selectedSectionId === section.id;
        const totalSections = (this.layout.sections || []).length;

        // Render fields flat with grid-column spans (sortable handles reordering)
        // 6-column grid: rowColumns=1 → span 6, rowColumns=2 → span 3, rowColumns=3 → span 2
        const sorted = fields
            .sort((a, b) => (a.row ?? 0) - (b.row ?? 0) || (a.columnInRow ?? 0) - (b.columnInRow ?? 0));
        const fieldsHtml = sorted
            .map(f => this.renderField(f, 6 / (f.rowColumns || 1)))
            .join('');

        return `
            <div class="mb-canvas-section ${isSelected ? 'selected' : ''}"
                 data-section-id="${section.id}" data-section-index="${index}">
                <div class="mb-section-header">
                    <span class="mb-section-drag-handle" title="Drag to reorder">&#9776;</span>
                    <span class="mb-section-title" data-action="select-section">${escapeHtml(section.title || 'Main')}</span>
                    ${totalSections > 1 ? `
                        <div class="mb-section-controls">
                            <button class="mb-section-delete" data-action="delete-section" data-section="${section.id}" title="Delete Section">&#128465;</button>
                        </div>
                    ` : ''}
                </div>
                <div class="mb-section-body-wrap">
                    <div class="mb-canvas-column mb-archive-fields" data-column="0" data-section="${section.id}">
                        ${fieldsHtml}
                        <div class="mb-drop-placeholder">Drop field here</div>
                    </div>
                </div>
            </div>
        `;
    }

    renderMockButton(name) {
        if (name === 'choir-multiselect') {
            const entry = (this.layout.behaviors || []).find(b => (typeof b === 'object' ? b.name : b) === 'choir-multiselect');
            const params = (typeof entry === 'object') ? (entry.params || {}) : {};
            const showWarmUp = params.showWarmUp !== false;
            return (showWarmUp ? `<span class="mb-mock-btn mb-bfb-teal">\u{23F0} Warm-Up</span>` : '')
                 + `<span class="mb-mock-btn mb-bfb-purple" style="margin-left:4px;">\u{1F3B5} Choir &#9662;</span>`;
        }
        const buttons = {
            'mass-setting-loader': `<span class="mb-mock-btn mb-bfb-purple">\u{2699}\uFE0F Load Mass Setting</span>`,
            'download-all': `<span class="mb-mock-btn mb-mock-ghost">\u{1F4E5} Download All</span>`,
            'cantor-email': `<span class="mb-mock-btn mb-bfb-blue">\u{1F4C4} PDF for Musicians</span>`,
            'organist-email': `<span class="mb-mock-btn mb-bfb-blue">\u{1F4E7} Email Organist</span>`,
            'oneanddone-invite': `<span class="mb-mock-btn mb-bfb-blue">\u{1F3B6} Invite One & Done</span>`,
        };
        return buttons[name] || '';
    }

    _getInlineBehaviors() {
        const set = new Set();
        for (const sec of (this.layout.sections || [])) {
            for (const f of (sec.fields || [])) {
                if (f.type === 'behavior-button' && f.behaviorName) set.add(f.behaviorName);
            }
        }
        return set;
    }

    // ============================================================
    // COLUMN WIDTH RESIZERS
    // ============================================================

    /**
     * Position resizers at actual column boundaries (accounts for grid gap + padding).
     */
    positionResizers(wrap) {
        if (!wrap) {
            this.container.querySelectorAll('.mb-section-body-wrap').forEach(w => this.positionResizers(w));
            return;
        }
        const columns = wrap.querySelectorAll('.mb-canvas-column');
        const resizers = wrap.querySelectorAll('.mb-col-resizer');
        const wrapLeft = wrap.getBoundingClientRect().left;

        resizers.forEach((resizer, i) => {
            const col = columns[i];
            if (!col) return;
            const colRect = col.getBoundingClientRect();
            const nextCol = columns[i + 1];
            if (!nextCol) return;
            const nextRect = nextCol.getBoundingClientRect();
            // Center resizer in the gap between two columns
            const gapCenter = (colRect.right + nextRect.left) / 2 - wrapLeft;
            resizer.style.left = `${gapCenter - 7}px`; // 7 = half of 14px resizer width
        });
    }

    initColumnResizers() {
        // Initial positioning
        this.positionResizers();

        this.container.querySelectorAll('.mb-col-resizer').forEach(resizer => {
            resizer.addEventListener('mousedown', (e) => {
                e.preventDefault();
                const sectionId = resizer.dataset.section;
                const colIndex = parseInt(resizer.dataset.colIndex);
                const section = this.layout.sections.find(s => s.id === sectionId);
                if (!section) return;

                const columns = section.columns || 1;
                const wrap = resizer.closest('.mb-section-body-wrap');
                const body = wrap.querySelector('.mb-section-body');
                const totalWidth = body.clientWidth;
                const startX = e.clientX;

                if (!section.columnWidths || section.columnWidths.length !== columns) {
                    section.columnWidths = Array(columns).fill(parseFloat((100 / columns).toFixed(1)));
                }
                const startWidths = [...section.columnWidths];

                resizer.classList.add('active');

                // Percentage tooltip
                const tooltip = document.createElement('div');
                tooltip.className = 'mb-resize-tooltip';
                document.body.appendChild(tooltip);

                const onMove = (moveE) => {
                    const dx = moveE.clientX - startX;
                    const dPct = (dx / totalWidth) * 100;
                    const sum = startWidths[colIndex] + startWidths[colIndex + 1];

                    let newLeft = startWidths[colIndex] + dPct;
                    let newRight = startWidths[colIndex + 1] - dPct;

                    const minW = 15;
                    if (newLeft < minW) { newLeft = minW; newRight = sum - minW; }
                    if (newRight < minW) { newRight = minW; newLeft = sum - minW; }

                    section.columnWidths[colIndex] = Math.round(newLeft * 10) / 10;
                    section.columnWidths[colIndex + 1] = Math.round(newRight * 10) / 10;

                    body.style.gridTemplateColumns = section.columnWidths.map(w => w + '%').join(' ');

                    // Reposition resizers based on actual DOM after grid update
                    this.positionResizers(wrap);

                    // Update tooltip
                    tooltip.textContent = section.columnWidths.map(w => Math.round(w) + '%').join(' / ');
                    tooltip.style.left = (moveE.clientX + 12) + 'px';
                    tooltip.style.top = (moveE.clientY - 28) + 'px';
                };

                const onUp = () => {
                    resizer.classList.remove('active');
                    tooltip.remove();
                    document.removeEventListener('mousemove', onMove);
                    document.removeEventListener('mouseup', onUp);
                    this.callbacks.onChange();
                };

                document.addEventListener('mousemove', onMove);
                document.addEventListener('mouseup', onUp);
            });
        });
    }

    // ============================================================
    // HEADER/FOOTER DROP ZONES
    // ============================================================

    initHeaderFooterDropZones() {
        // Make existing behavior buttons in header/footer draggable
        this.container.querySelectorAll('.mb-hf-behavior').forEach(el => {
            el.setAttribute('draggable', 'true');
            el.addEventListener('dragstart', (e) => {
                e.stopPropagation();
                const data = {
                    paletteItem: true,
                    fieldType: 'behavior-button',
                    behaviorName: el.dataset.behaviorName,
                    behaviorLabel: el.querySelector('.mb-mock-btn')?.textContent?.trim() || el.dataset.behaviorName
                };
                e.dataTransfer.setData('text/plain', JSON.stringify(data));
                e.dataTransfer.effectAllowed = 'copyMove';
                el.style.opacity = '0.4';
            });
            el.addEventListener('dragend', () => {
                el.style.opacity = '';
            });
        });

        // Drop zones on header/footer
        this.container.querySelectorAll('[data-drop-target]').forEach(zone => {
            const position = zone.dataset.dropTarget; // 'header' or 'footer'

            zone.addEventListener('dragover', (e) => {
                e.preventDefault();
                e.dataTransfer.dropEffect = 'copy';
                zone.classList.add('mb-drop-active');
            });

            zone.addEventListener('dragleave', (e) => {
                // Only remove if truly leaving the zone (not entering a child)
                if (!zone.contains(e.relatedTarget)) {
                    zone.classList.remove('mb-drop-active');
                }
            });

            zone.addEventListener('drop', (e) => {
                e.preventDefault();
                zone.classList.remove('mb-drop-active');

                let data;
                try {
                    data = JSON.parse(e.dataTransfer.getData('text/plain'));
                } catch { return; }

                if (!data?.paletteItem || data.fieldType !== 'behavior-button' || !data.behaviorName) return;

                const behaviorName = data.behaviorName;
                const behaviors = this.layout.behaviors || [];
                const availBehaviors = getAvailableBehaviors();

                // Remove existing entry first
                const existingIdx = behaviors.findIndex(b => (typeof b === 'string' ? b : b.name) === behaviorName);
                let entry;
                if (existingIdx !== -1) {
                    entry = behaviors.splice(existingIdx, 1)[0];
                    if (typeof entry === 'string') entry = { name: entry };
                    entry.position = position;
                } else {
                    entry = { name: behaviorName, position };
                }

                // Determine insert index based on drop X position relative to existing buttons
                const btnEls = Array.from(zone.querySelectorAll('.mb-hf-behavior'));
                let insertBeforeBehavior = null;
                for (const btnEl of btnEls) {
                    if (btnEl.dataset.behaviorName === behaviorName) continue; // skip self
                    const rect = btnEl.getBoundingClientRect();
                    if (e.clientX < rect.left + rect.width / 2) {
                        insertBeforeBehavior = btnEl.dataset.behaviorName;
                        break;
                    }
                }

                if (insertBeforeBehavior) {
                    // Insert before the target behavior in the array
                    const targetIdx = behaviors.findIndex(b => (typeof b === 'string' ? b : b.name) === insertBeforeBehavior);
                    if (targetIdx !== -1) {
                        behaviors.splice(targetIdx, 0, entry);
                    } else {
                        behaviors.push(entry);
                    }
                } else {
                    // Append at end — but after the last button-behavior of this position
                    let lastIdx = -1;
                    for (let i = 0; i < behaviors.length; i++) {
                        const bName = typeof behaviors[i] === 'string' ? behaviors[i] : behaviors[i].name;
                        const bDef = availBehaviors.find(b => b.name === bName);
                        if (!bDef?.hasButton) continue;
                        const bPos = typeof behaviors[i] === 'string'
                            ? (bDef.defaultPosition || 'footer')
                            : (behaviors[i].position || bDef.defaultPosition || 'footer');
                        if (bPos === position) lastIdx = i;
                    }
                    behaviors.splice(lastIdx + 1, 0, entry);
                }

                this.layout.behaviors = behaviors;

                // If it was placed as a field in a section, remove it from there
                for (const sec of (this.layout.sections || [])) {
                    const fIdx = sec.fields.findIndex(f => f.type === 'behavior-button' && f.behaviorName === behaviorName);
                    if (fIdx !== -1) {
                        sec.fields.splice(fIdx, 1);
                        break;
                    }
                }

                this.rerender();
                this.callbacks.onChange();
                this.deselect();
            });
        });
    }

    // ============================================================
    // HTML5 DROP ZONES (for palette drags)
    // ============================================================

    initDropZones() {
        this.container.querySelectorAll('.mb-canvas-column').forEach(col => {
            col.addEventListener('dragover', (e) => {
                e.preventDefault();
                e.dataTransfer.dropEffect = 'copy';
                col.style.borderColor = 'rgba(129, 140, 248, 0.5)';
                col.style.background = 'rgba(129, 140, 248, 0.05)';
            });
            col.addEventListener('dragleave', () => {
                col.style.borderColor = '';
                col.style.background = '';
            });
            col.addEventListener('drop', (e) => {
                e.preventDefault();
                col.style.borderColor = '';
                col.style.background = '';

                let data;
                try {
                    data = JSON.parse(e.dataTransfer.getData('text/plain'));
                } catch { return; }

                if (!data?.paletteItem) return;

                const sectionId = col.dataset.section;
                const column = parseInt(col.dataset.column);
                const section = this.layout.sections.find(s => s.id === sectionId);
                if (!section) return;

                let newField;
                if (data.fieldType === 'behavior-button' && data.behaviorName) {
                    // Remove existing behavior-button field if moving from another section
                    for (const sec of this.layout.sections) {
                        const fIdx = sec.fields.findIndex(f => f.type === 'behavior-button' && f.behaviorName === data.behaviorName);
                        if (fIdx !== -1) {
                            sec.fields.splice(fIdx, 1);
                            break;
                        }
                    }
                    // Behavior button
                    newField = {
                        id: `btn_${data.behaviorName}`,
                        type: 'behavior-button',
                        behaviorName: data.behaviorName,
                        label: data.behaviorLabel || data.behaviorName,
                        column
                    };
                    // Auto-enable the behavior if not already active
                    const behaviors = this.layout.behaviors || [];
                    const bNames = behaviors.map(b => typeof b === 'string' ? b : b.name);
                    if (!bNames.includes(data.behaviorName)) {
                        behaviors.push({ name: data.behaviorName, position: 'footer' });
                        this.layout.behaviors = behaviors;
                    }
                } else if (data.customField) {
                    // Custom field from palette
                    newField = {
                        id: `custom_${data.customField}`,
                        type: data.fieldType,
                        label: data.customLabel || data.customField,
                        dbKey: data.customDb || `Custom_${data.customField}`,
                        column
                    };
                } else {
                    newField = this.createFieldFromPalette(data.fieldType, data.registryKey, {
                        dismissalKind: data.dismissalKind,
                        label: data.label,
                    });
                    newField.column = column;
                }

                section.fields.push(newField);
                this.rerender();
                this.callbacks.onChange();
                this.selectField(newField.id);
            });
        });
    }

    // ============================================================
    // SORTABLE
    // ============================================================

    initSortable() {
        if (!Sortable) return;

        // Section sorting
        const sectionsContainer = this.container.querySelector('#mbCanvasSections');
        if (sectionsContainer) {
            this.sectionSortable = new Sortable(sectionsContainer, {
                handle: '.mb-section-drag-handle',
                animation: 150,
                ghostClass: 'mb-sortable-ghost',
                onEnd: (evt) => this.handleSectionReorder(evt)
            });
        }

        // Field sorting within columns (and cross-column)
        // Behavior buttons are excluded — they use native HTML5 drag for header/footer/section flexibility
        this.container.querySelectorAll('.mb-canvas-column').forEach(col => {
            const instance = new Sortable(col, {
                group: 'builder-fields',
                animation: 150,
                ghostClass: 'mb-sortable-ghost',
                dragClass: 'mb-sortable-drag',
                filter: '.mb-drop-placeholder, .mb-canvas-behavior-btn',
                preventOnFilter: false,
                onAdd: (evt) => this.handleFieldMove(evt),
                onEnd: (evt) => this.handleFieldReorder(evt)
            });
            this.sortableInstances.push(instance);
        });

        // Native drag for behavior-button fields in sections
        this.container.querySelectorAll('.mb-canvas-behavior-btn').forEach(el => {
            el.setAttribute('draggable', 'true');
            el.addEventListener('dragstart', (e) => {
                e.stopPropagation();
                const data = {
                    paletteItem: true,
                    fieldType: 'behavior-button',
                    behaviorName: el.dataset.behaviorName || '',
                    behaviorLabel: el.querySelector('.mb-mock-btn')?.textContent?.trim() || ''
                };
                e.dataTransfer.setData('text/plain', JSON.stringify(data));
                e.dataTransfer.effectAllowed = 'copyMove';
                el.style.opacity = '0.4';
            });
            el.addEventListener('dragend', () => {
                el.style.opacity = '';
            });
        });
    }

    handleSectionReorder(evt) {
        const { oldIndex, newIndex } = evt;
        if (oldIndex === newIndex) return;

        // Read new DOM order by section ID
        const sectionEls = Array.from(evt.from.querySelectorAll('.mb-canvas-section'));
        const domOrder = sectionEls.map(el => el.dataset.sectionId).filter(Boolean);

        // Separate hidden sections (like sec_readings) that aren't in the DOM
        const hiddenSections = this.layout.sections.filter(s => !domOrder.includes(s.id));

        // Rebuild visible sections in DOM order
        const reordered = domOrder
            .map(id => this.layout.sections.find(s => s.id === id))
            .filter(Boolean);

        // Combine: visible sections first, then hidden
        this.layout.sections.length = 0;
        this.layout.sections.push(...reordered, ...hiddenSections);

        this.callbacks.onChange();
    }

    handleFieldMove(evt) {
        const fieldId = evt.item.dataset.fieldId;
        const newSectionId = evt.to.dataset.section;
        const newColumn = parseInt(evt.to.dataset.column);

        if (!fieldId || !newSectionId) return;

        // If coming from palette (cloned), create new field
        if (evt.item.dataset.paletteItem) {
            const fieldType = evt.item.dataset.fieldType;
            const registryKey = evt.item.dataset.registryKey || null;
            const newField = this.createFieldFromPalette(fieldType, registryKey, {
                dismissalKind: evt.item.dataset.dismissalKind || null,
                label: evt.item.dataset.label || null,
            });
            newField.column = newColumn;

            const targetSection = this.layout.sections.find(s => s.id === newSectionId);
            if (targetSection) {
                const insertIdx = evt.newIndex;
                const colFields = targetSection.fields.filter(f => f.column === newColumn);
                // Insert at position
                const actualIdx = targetSection.fields.indexOf(colFields[insertIdx]) || targetSection.fields.length;
                targetSection.fields.splice(actualIdx, 0, newField);
            }

            this.rerender();
            this.callbacks.onChange();
            this.selectField(newField.id);
            return;
        }

        // Moving between sections/columns
        // Remove from old location
        for (const section of this.layout.sections) {
            const idx = section.fields.findIndex(f => f.id === fieldId);
            if (idx !== -1) {
                const [field] = section.fields.splice(idx, 1);
                field.column = newColumn;

                // Add to new section at the correct position
                const targetSection = this.layout.sections.find(s => s.id === newSectionId);
                if (targetSection) {
                    const colFields = targetSection.fields.filter(f => f.column === newColumn);
                    const insertAt = evt.newIndex;
                    if (insertAt >= colFields.length || colFields.length === 0) {
                        // Append after the last field of this column
                        const lastColField = colFields[colFields.length - 1];
                        const afterIdx = lastColField
                            ? targetSection.fields.indexOf(lastColField) + 1
                            : targetSection.fields.length;
                        targetSection.fields.splice(afterIdx, 0, field);
                    } else {
                        // Insert before the field currently at that position
                        const refField = colFields[insertAt];
                        const refIdx = targetSection.fields.indexOf(refField);
                        targetSection.fields.splice(refIdx, 0, field);
                    }
                }
                // Recalc rows for archive mode
                if (this.mode === 'archive' && targetSection) {
                    this._recalcArchiveRows(targetSection.fields);
                }
                break;
            }
        }

        this.rerender();
        this.callbacks.onChange();
    }

    handleFieldReorder(evt) {
        const sectionId = evt.from.dataset.section;
        const column = parseInt(evt.from.dataset.column);
        const section = this.layout.sections.find(s => s.id === sectionId);
        if (!section) return;

        // Rebuild field order from DOM
        const fieldEls = evt.from.querySelectorAll('.mb-canvas-field');
        const reorderedIds = Array.from(fieldEls).map(el => el.dataset.fieldId);

        // Get fields for this column and reorder them
        const colFields = section.fields.filter(f => f.column === column);
        const otherFields = section.fields.filter(f => f.column !== column);

        const reordered = reorderedIds
            .map(id => colFields.find(f => f.id === id))
            .filter(Boolean);

        // For archive fields: recalculate row/columnInRow from flat order
        if (this.mode === 'archive') {
            this._recalcArchiveRows(reordered);
        }

        section.fields = [...otherFields, ...reordered];
        this.callbacks.onChange();
    }

    /**
     * Recalculate row/columnInRow for archive fields based on flat order.
     * Fields with rowColumns > 1 fill a row, then the next field starts a new row.
     */
    _recalcArchiveRows(fields) {
        let row = 0;
        let colInRow = 0;
        let currentRowCols = 1;

        for (const f of fields) {
            const wantCols = f.rowColumns || 1;

            if (colInRow === 0) {
                // Starting a new row
                currentRowCols = wantCols;
                f.row = row;
                f.columnInRow = 0;
                colInRow = 1;
            } else if (wantCols === currentRowCols && colInRow < currentRowCols) {
                // Fits in the current row
                f.row = row;
                f.rowColumns = currentRowCols;
                f.columnInRow = colInRow;
                colInRow++;
            } else {
                // New row
                row++;
                currentRowCols = wantCols;
                f.row = row;
                f.columnInRow = 0;
                colInRow = 1;
            }

            if (colInRow >= currentRowCols) {
                row++;
                colInRow = 0;
            }
        }
    }

    // ============================================================
    // CLICK HANDLING
    // ============================================================

    handleClick(e) {
        const target = e.target;

        // Select section
        if (target.closest('[data-action="select-section"]')) {
            const sectionEl = target.closest('.mb-canvas-section');
            const sectionId = sectionEl?.dataset.sectionId;
            if (sectionId) this.selectSection(sectionId);
            return;
        }

        // Set columns
        if (target.closest('[data-action="set-cols"]')) {
            const btn = target.closest('[data-action="set-cols"]');
            const sectionId = btn.dataset.section;
            const cols = parseInt(btn.dataset.cols);
            this.setSectionColumns(sectionId, cols);
            return;
        }

        // Delete section
        if (target.closest('[data-action="delete-section"]')) {
            const btn = target.closest('[data-action="delete-section"]');
            this.deleteSection(btn.dataset.section);
            return;
        }

        // Delete field
        if (target.closest('[data-action="delete-field"]')) {
            e.stopPropagation();
            const btn = target.closest('[data-action="delete-field"]');
            this.deleteField(btn.dataset.field);
            return;
        }

        // Delete behavior button from header/footer
        if (target.closest('[data-action="delete-hf-behavior"]')) {
            e.stopPropagation();
            const btn = target.closest('[data-action="delete-hf-behavior"]');
            this.deleteHeaderFooterBehavior(btn.dataset.behavior);
            return;
        }

        // Select documents panel (archive)
        if (target.closest('[data-action="select-documents"]') || target.closest('[data-action="configure-documents"]')) {
            this.callbacks.onDocumentsSelect?.();
            return;
        }

        // Select behavior button in header/footer
        const hfBehavior = target.closest('.mb-hf-behavior');
        if (hfBehavior && !target.closest('[data-action="delete-hf-behavior"]')) {
            this.selectBehavior(hfBehavior.dataset.behaviorName);
            return;
        }

        // Select field
        const fieldEl = target.closest('.mb-canvas-field');
        if (fieldEl) {
            this.selectField(fieldEl.dataset.fieldId);
            return;
        }

        // Deselect if clicking anywhere that isn't a field, section header, or action button
        this.deselect();
    }

    selectField(fieldId) {
        this.selectedFieldId = fieldId;
        this.selectedSectionId = null;
        this.selectedBehaviorName = null;

        this.container.querySelectorAll('.mb-canvas-field').forEach(el => {
            el.classList.toggle('selected', el.dataset.fieldId === fieldId);
        });
        this.container.querySelectorAll('.mb-canvas-section, .mb-hf-behavior').forEach(el => {
            el.classList.remove('selected');
        });

        this.callbacks.onFieldSelect(fieldId);
    }

    selectSection(sectionId) {
        this.selectedSectionId = sectionId;
        this.selectedFieldId = null;
        this.selectedBehaviorName = null;

        this.container.querySelectorAll('.mb-canvas-section').forEach(el => {
            el.classList.toggle('selected', el.dataset.sectionId === sectionId);
        });
        this.container.querySelectorAll('.mb-canvas-field, .mb-hf-behavior').forEach(el => {
            el.classList.remove('selected');
        });

        this.callbacks.onSectionSelect(sectionId);
    }

    selectBehavior(behaviorName) {
        this.selectedBehaviorName = behaviorName;
        this.selectedFieldId = null;
        this.selectedSectionId = null;

        this.container.querySelectorAll('.mb-canvas-field, .mb-canvas-section').forEach(el => {
            el.classList.remove('selected');
        });
        this.container.querySelectorAll('.mb-hf-behavior').forEach(el => {
            el.classList.toggle('selected', el.dataset.behaviorName === behaviorName);
        });

        this.callbacks.onBehaviorSelect(behaviorName);
    }

    deselect() {
        this.selectedFieldId = null;
        this.selectedSectionId = null;
        this.selectedBehaviorName = null;
        this.container.querySelectorAll('.selected').forEach(el => el.classList.remove('selected'));
        this.callbacks.onDeselect();
    }

    // ============================================================
    // MUTATIONS
    // ============================================================

    addSection() {
        const newSection = {
            id: `sec_${Date.now()}`,
            title: 'New Section',
            columns: 1,
            collapsible: false,
            fields: []
        };
        // Insert before sec_readings (if it exists) to keep it at the end
        const readingsIdx = this.layout.sections.findIndex(s => s.id === 'sec_readings');
        if (readingsIdx !== -1) {
            this.layout.sections.splice(readingsIdx, 0, newSection);
        } else {
            this.layout.sections.push(newSection);
        }
        this.rerender();
        this.callbacks.onChange();
        this.selectSection(newSection.id);
    }

    deleteSection(sectionId) {
        const idx = this.layout.sections.findIndex(s => s.id === sectionId);
        if (idx === -1) return;
        this.layout.sections.splice(idx, 1);
        this.rerender();
        this.callbacks.onChange();
        this.deselect();
    }

    setSectionColumns(sectionId, cols) {
        const section = this.layout.sections.find(s => s.id === sectionId);
        if (!section) return;
        section.columns = cols;
        delete section.columnWidths; // Reset to equal widths

        // Clamp field columns
        section.fields.forEach(f => {
            if (f.column >= cols) f.column = cols - 1;
        });

        this.rerender();
        this.callbacks.onChange();
    }

    deleteField(fieldId) {
        for (const section of this.layout.sections) {
            const idx = section.fields.findIndex(f => f.id === fieldId);
            if (idx !== -1) {
                const field = section.fields[idx];
                section.fields.splice(idx, 1);

                // Auto-remove behavior when its button field is deleted
                if (field.type === 'behavior-button' && field.behaviorName) {
                    const behaviors = this.layout.behaviors || [];
                    const bIdx = behaviors.findIndex(b => (typeof b === 'string' ? b : b.name) === field.behaviorName);
                    if (bIdx !== -1) behaviors.splice(bIdx, 1);
                }

                this.rerender();
                this.callbacks.onChange();
                this.deselect();
                return;
            }
        }
    }

    deleteHeaderFooterBehavior(behaviorName) {
        const behaviors = this.layout.behaviors || [];
        const idx = behaviors.findIndex(b => (typeof b === 'string' ? b : b.name) === behaviorName);
        if (idx !== -1) {
            behaviors.splice(idx, 1);
            this.rerender();
            this.callbacks.onChange();
            this.deselect(); // Refresh props panel to update button state
        }
    }

    createFieldFromPalette(type, registryKey, extras = {}) {
        const id = `fld_${Date.now()}_${Math.random().toString(36).substr(2, 4)}`;
        const registry = registryKey ? MUSIC_FIELD_REGISTRY[registryKey] : null;

        // Dismissal-Felder (Catholic-spezifisch): Children's / OCIA Dismissal
        if (type === 'dismissal') {
            const kind = extras.dismissalKind === 'ocia' ? 'ocia' : 'children';
            const flagDbKey = kind === 'ocia' ? 'OCIADismissal' : 'ChildrenDismissal';
            return {
                id: flagDbKey,
                type: 'dismissal',
                dismissalKind: kind,
                dbKey: flagDbKey,
                label: extras.label || (kind === 'ocia' ? 'OCIA Dismissal' : "Children's Dismissal"),
                column: 0
            };
        }

        // Archive field types (row/columnInRow are recalculated by _recalcArchiveRows on render)
        if (type.startsWith('archive-')) {
            const archiveDef = ARCHIVE_FIELD_TYPES.find(f => f.key === type);
            return {
                id: type === 'archive-divider' ? `div_${Date.now()}` : (ARCHIVE_DB_KEYS[type] || id),
                type,
                dbKey: ARCHIVE_DB_KEYS[type] || '',
                label: archiveDef?.label || type,
                row: 999,
                rowColumns: 1,
                columnInRow: 0,
                column: 0
            };
        }

        if (type === 'music-select' && registry) {
            return {
                id: registryKey || id,
                type: 'music-select',
                registryKey,
                label: registry.label,
                dbKey: registry.dbKey,
                column: 0
            };
        }

        const defaults = {
            'text': { label: 'Text Field', dbKey: '', placeholder: '' },
            'textarea': { label: 'Notes', dbKey: 'Bemerkung', placeholder: 'Add notes...' },
            'checkbox': { label: 'Checkbox', dbKey: '' },
            'select': { label: 'Text', dbKey: 'Text', options: [] },
            'time': { label: 'Time', dbKey: '' },
            'time-pair': { label: 'Time Pair', pairIndex: 1, dbKeyVon: 'ChoirVon1', dbKeyBis: 'ChoirBis1' },
            'readonly': { label: 'Read-only', dbKey: '' },
            'spacer': { label: 'Spacer', height: 56 }
        };

        return {
            id,
            type,
            ...defaults[type] || { label: type },
            column: 0
        };
    }
}
