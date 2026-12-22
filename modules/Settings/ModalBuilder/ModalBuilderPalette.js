/**
 * /modules/Settings/ModalBuilder/ModalBuilderPalette.js
 * Field palette (left panel) - drag fields onto the canvas.
 *
 * Mode-aware:
 * - Service mode: Shows Music Fields (from MUSIC_FIELD_REGISTRY)
 * - Archive mode: Shows Archive field types
 */

import { MUSIC_FIELD_REGISTRY } from '/src/core/MusicFieldRegistry.js';
import { escapeHtml } from '/src/core/utils.js';

// Archive field types for the palette
export const ARCHIVE_FIELD_TYPES = [
    { key: 'archive-title', label: 'Title', icon: '\u{1F4DD}' },
    { key: 'archive-composer', label: 'Composer', icon: '\u{1F3B5}' },
    { key: 'archive-divider', label: 'Divider', icon: '\u2014' },
    { key: 'archive-key', label: 'Key', icon: '\u{1F3B9}' },
    { key: 'archive-difficulty', label: 'Difficulty', icon: '\u{1F4CA}' },
    { key: 'archive-duration', label: 'Duration', icon: '\u{23F1}' },
    { key: 'archive-hymnal', label: 'Hymnal', icon: '\u{1F4D6}' },
    { key: 'archive-hymnal-number', label: 'Hymnal Number', icon: '#' },
    { key: 'archive-tune', label: 'Tune', icon: '\u{1F3B6}' },
    { key: 'archive-language', label: 'Language', icon: '\u{1F310}' },
    { key: 'archive-instrumentation', label: 'Instrumentation', icon: '\u{1F3BB}' },
    { key: 'archive-jahreskreis', label: 'Lectionary Cycle', icon: '\u{1F4C5}' },
    { key: 'archive-verses', label: 'Verses (Quill)', icon: '\u{1F4DC}' },
    { key: 'archive-alleluia-refrain', label: 'Alleluia Refrain', icon: '\u{1F3BC}' },
];

// Map archive field type key to default DB key
export const ARCHIVE_DB_KEYS = {
    'archive-title': 'Title',
    'archive-composer': 'ComposerID',
    'archive-divider': '',
    'archive-key': 'Key',
    'archive-difficulty': 'Difficulty',
    'archive-duration': 'Duration',
    'archive-hymnal': 'HymnalsID',
    'archive-hymnal-number': 'Hymnal Number',
    'archive-tune': 'TunesID',
    'archive-language': 'LanguageID',
    'archive-instrumentation': 'Voicing',
    'archive-jahreskreis': 'Lectionary Cycle',
    'archive-verses': 'Verses',
    'archive-alleluia-refrain': 'AlleluiaRefrain',
};

export class ModalBuilderPalette {
    constructor(container, layout, opts = {}) {
        this.container = container;
        this.layout = layout;
        this.mode = opts.mode || layout.mode || 'service';
        this.render();
    }

    setLayout(layout) {
        this.layout = layout;
    }

    render() {
        if (this.mode === 'archive') {
            this._renderArchive();
        } else {
            this._renderService();
        }
        this._initDragEvents();
    }

    _renderArchive() {
        // Collect used archive field types
        const usedKeys = new Set();
        for (const sec of (this.layout.sections || [])) {
            for (const f of (sec.fields || [])) {
                if (f.type && f.type.startsWith('archive-')) usedKeys.add(f.type);
            }
        }

        const fieldsHtml = ARCHIVE_FIELD_TYPES.map(f => {
            // Divider can be used multiple times
            const used = f.key !== 'archive-divider' && usedKeys.has(f.key);
            return `
                <div class="mb-palette-item ${used ? 'mb-palette-used' : ''}"
                     ${used ? '' : 'draggable="true"'}
                     data-palette-item="true"
                     data-field-type="${escapeHtml(f.key)}">
                    <span class="mb-pi-icon">${used ? '&#10003;' : f.icon}</span>
                    <span class="mb-pi-label">${escapeHtml(f.label)}</span>
                </div>
            `;
        }).join('');

        this.container.innerHTML = `
            <div class="mb-palette-header">Archive Fields</div>
            ${fieldsHtml}
        `;
    }

    _renderService() {
        // Collect all registry keys + dismissal-kinds already used on the canvas
        const usedKeys = new Set();
        const usedDismissals = new Set();
        for (const sec of (this.layout.sections || [])) {
            for (const f of (sec.fields || [])) {
                if (f.registryKey) usedKeys.add(f.registryKey);
                if (f.type === 'dismissal' && f.dismissalKind) usedDismissals.add(f.dismissalKind);
            }
        }

        // Group registry fields by category
        const byCategory = {};
        for (const [key, field] of Object.entries(MUSIC_FIELD_REGISTRY)) {
            const cat = field.category || 'other';
            if (!byCategory[cat]) byCategory[cat] = [];
            byCategory[cat].push({ key, ...field });
        }

        const categoryLabels = {
            organ: 'Organ',
            hymntune: 'Hymns',
            psalm: 'Psalm',
            alleluia: 'Alleluia',
            liturgy: 'Liturgy',
            choir: 'Choir',
            other: 'Other'
        };

        const musicHtml = Object.entries(byCategory).map(([cat, fields]) => `
            <div class="mb-palette-group">
                <div class="mb-palette-group-title">${escapeHtml(categoryLabels[cat] || cat)}</div>
                ${fields.map(f => {
                    const used = usedKeys.has(f.key);
                    return `
                    <div class="mb-palette-item ${used ? 'mb-palette-used' : ''}"
                         ${used ? '' : 'draggable="true"'}
                         data-palette-item="true"
                         data-field-type="music-select"
                         data-registry-key="${escapeHtml(f.key)}">
                        <span class="mb-pi-icon">${used ? '&#10003;' : '&#127925;'}</span>
                        <span class="mb-pi-label">${escapeHtml(f.label)}</span>
                    </div>
                    `;
                }).join('')}
            </div>
        `).join('');

        const generalFields = [
            { type: 'music-select', registryKey: 'Text', label: 'Text', icon: '&#9776;' },
            { type: 'textarea', label: 'Notes', icon: '&#128196;' },
            { type: 'spacer', label: 'Spacer', icon: '&#8942;' },
            // Catholic-spezifisch: Liturgische Dismissals
            { type: 'dismissal', dismissalKind: 'children', label: "Children's Dismissal", icon: '\u{1F9D2}' },
            { type: 'dismissal', dismissalKind: 'ocia', label: 'OCIA Dismissal', icon: '\u{1F4D6}' },
        ];

        const generalHtml = `
            <div class="mb-palette-group">
                <div class="mb-palette-group-title">General</div>
                ${generalFields.map(f => {
                    const used =
                      (f.registryKey && usedKeys.has(f.registryKey)) ||
                      (f.type === 'dismissal' && usedDismissals.has(f.dismissalKind));
                    return `
                    <div class="mb-palette-item ${used ? 'mb-palette-used' : ''}"
                         ${used ? '' : 'draggable="true"'}
                         data-palette-item="true"
                         data-field-type="${f.type}"
                         ${f.registryKey ? `data-registry-key="${f.registryKey}"` : ''}
                         ${f.dismissalKind ? `data-dismissal-kind="${f.dismissalKind}"` : ''}
                         ${f.label ? `data-label="${escapeHtml(f.label)}"` : ''}>
                        <span class="mb-pi-icon">${used ? '&#10003;' : f.icon}</span>
                        <span class="mb-pi-label">${escapeHtml(f.label)}</span>
                    </div>
                    `;
                }).join('')}
            </div>
        `;

        this.container.innerHTML = `
            <div class="mb-palette-header">Music Fields</div>
            ${musicHtml}
            <div class="mb-palette-header" style="margin-top:16px;">General</div>
            ${generalHtml}
        `;
    }

    _initDragEvents() {
        this.container.querySelectorAll('.mb-palette-item:not(.mb-palette-used)').forEach(item => {
            item.addEventListener('dragstart', (e) => {
                const data = {
                    paletteItem: true,
                    fieldType: item.dataset.fieldType,
                    registryKey: item.dataset.registryKey || null,
                    dismissalKind: item.dataset.dismissalKind || null,
                    label: item.dataset.label || null,
                };
                e.dataTransfer.setData('text/plain', JSON.stringify(data));
                e.dataTransfer.effectAllowed = 'copy';
                item.classList.add('dragging');
            });
            item.addEventListener('dragend', () => {
                item.classList.remove('dragging');
            });
        });
    }
}
