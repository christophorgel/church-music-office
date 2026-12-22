/**
 * /src/components/SearchableSelect.js
 * Wiederverwendbare durchsuchbare Select-Komponente
 * Dark Theme - passend zum Modal-Design
 *
 * FIXED: Dropdown uses position:fixed to escape modal overflow
 */

import { logger } from '/src/core/logger.js';
import { normalizeText, escapeHtml } from '/src/core/utils.js';

// ============================================================
// CSS INJECTION
// ============================================================

let stylesInjected = false;

function injectStyles() {
    if (stylesInjected) return;
    stylesInjected = true;
    
    const style = document.createElement('style');
    style.id = 'searchable-select-styles';
    style.textContent = `
        /* ============================================
           SEARCHABLE SELECT COMPONENT
           ============================================ */
        
        .searchable-select-wrapper {
            position: relative;
            width: 100%;
        }
        
        /* Input - Dark Theme */
        .searchable-select-input {
            width: 100%;
            background: #ffffff !important;
            border: 1px solid #e5e7eb !important;
            color: #1e293b !important;
            padding: 10px 14px;
            padding-right: 38px;   /* schmaler → mehr Text vom ausgewählten Eintrag sichtbar */
            border-radius: 8px;
            font-size: 14px;
            outline: none;
            transition: border-color 0.2s, box-shadow 0.2s;
            cursor: text;
            background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' fill='none' viewBox='0 0 24 24' stroke='%236b7280' stroke-width='2'%3E%3Cpath stroke-linecap='round' stroke-linejoin='round' d='M19 9l-7 7-7-7' /%3E%3C/svg%3E") !important;
            background-repeat: no-repeat !important;
            background-position: right 12px center !important;
            background-size: 16px !important;
            background-color: #ffffff !important;
        }
        
        .searchable-select-input:focus {
            border-color: #e5e7eb !important;
            box-shadow: none !important;
        }
        
        .searchable-select-input::placeholder {
            color: #6b7280 !important;
            font-style: italic;
        }
        
        /* Clear button - only visible on focus */
        .searchable-select-clear {
            position: absolute;
            right: 10px;
            top: 50%;
            transform: translateY(-50%);
            width: 18px;
            height: 18px;
            background: #4b5563;
            border: none;
            border-radius: 50%;
            color: #ffffff;
            font-size: 14px;
            line-height: 1;
            cursor: pointer;
            display: none;
            align-items: center;
            justify-content: center;
            padding: 0;
        }
        
        .searchable-select-clear:hover {
            background: #6b7280;
        }
        
        .searchable-select-wrapper.has-value .searchable-select-clear {
            display: flex;
        }
        /* Bei gefülltem Feld den Chevron ausblenden — das × sitzt ganz rechts an seiner Stelle */
        .searchable-select-wrapper.has-value .searchable-select-input {
            background-image: none !important;
        }
        
        /* Dropdown - FIXED POSITION to escape modal */
        .searchable-select-dropdown {
            position: fixed !important;
            max-height: 280px;
            overflow-y: auto;
            background: #ffffff !important;
            border: 1px solid #e5e7eb !important;
            border-radius: 8px;
            z-index: 999999 !important;
            display: none;
            box-shadow: 0 8px 24px rgba(0, 0, 0, 0.4);
        }
        
        .ss-occ-hint { padding: 6px 12px; font-size: 11px; color: #7c3aed; background: #f5f3ff; border-bottom: 1px solid #ede9fe; font-weight: 600; }
        .searchable-select-dropdown.open {
            display: block !important;
        }
        
        /* Options */
        .searchable-select-option {
            padding: 10px 14px;
            cursor: pointer;
            color: #1e293b !important;
            font-size: 14px;
            transition: background 0.1s;
            border-bottom: 1px solid rgba(0, 0, 0, 0.08);
            background: #ffffff !important;
        }
        
        .searchable-select-option:last-child {
            border-bottom: none;
        }
        
        .searchable-select-option:hover,
        .searchable-select-option.highlighted {
            background: rgb(var(--brand-rgb) / 0.2) !important;
        }
        
        .searchable-select-option.selected {
            background: rgb(var(--brand-rgb) / 0.3) !important;
            font-weight: 500;
        }

        /* "Schlecht" markierte Werke (Works.Disliked) — rötlich hinterlegt */
        .searchable-select-option.disliked {
            background: #fde8e8 !important;
            color: #b91c1c !important;
        }
        .searchable-select-option.disliked .ss-ed-title,
        .searchable-select-option.disliked .ss-ed-hymnal { color: #b91c1c !important; }
        .searchable-select-option.disliked:hover,
        .searchable-select-option.disliked.highlighted {
            background: #fbd5d5 !important;
        }
        .searchable-select-option.disliked.selected {
            background: #f8c4c4 !important;
        }
        
        /* Scrollbar */
        .searchable-select-dropdown::-webkit-scrollbar {
            width: 8px;
        }
        
        .searchable-select-dropdown::-webkit-scrollbar-track {
            background: #ffffff;
        }
        
        .searchable-select-dropdown::-webkit-scrollbar-thumb {
            background: #e5e7eb;
            border-radius: 4px;
        }
        
        .searchable-select-dropdown::-webkit-scrollbar-thumb:hover {
            background: var(--brand-gold);
        }
        
        /* Disabled state */
        .searchable-select-wrapper.disabled .searchable-select-input {
            background: #ffffff !important;
            color: #4b5563 !important;
            cursor: not-allowed;
            pointer-events: none;
        }
        
        .searchable-select-wrapper.disabled .searchable-select-clear,
        .is-view-only .searchable-select-clear {
            display: none !important;
        }
        
        .searchable-select-wrapper.disabled {
            opacity: 0.5;
        }

        /* ── Grouped / Hymntune styles ── */
        .ss-group-header {
            display: flex; align-items: center; justify-content: space-between;
            padding: 6px 14px 5px;
            background: #ffffff !important;
            border-bottom: 1px solid #e5e7eb;
            font-size: 11px; font-weight: 700; color: #6b7280;
            text-transform: uppercase; letter-spacing: 0.5px;
            position: sticky; top: 0; z-index: 1;
        }
        .ss-group-badge {
            font-size: 10px; padding: 1px 8px; border-radius: 10px;
            background: rgb(var(--brand-rgb) / 0.25); color: var(--brand-mid);
            font-weight: 600; text-transform: none; letter-spacing: 0;
        }
        .ss-edition-item {
            display: flex !important; align-items: center; gap: 6px;
            padding: 9px 14px 9px 20px !important;
        }
        .ss-ed-arrow { color: #4b5563; font-size: 11px; flex-shrink: 0; }
        /* Hymn-Zeile: links Titel, rechts Hymnal */
        .ss-ed-title { color: #1e293b; font-weight: 500; flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .ss-ed-hymnal { color: #6b7280; font-size: 12px; white-space: nowrap; flex-shrink: 0; text-align: right; }
        .ss-sub-item {
            display: flex !important; align-items: center; gap: 6px;
            padding: 9px 14px 9px 20px !important;
        }
        .ss-sub-text {
            flex: 1; min-width: 0; color: #1e293b !important; font-weight: 500;
            overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
        }
        .ss-no-results { padding: 12px 14px; color: #6b7280; font-size: 13px; }
        /* Rubrik-Abschnitte (data-section, z. B. Choir / Hymn Tunes) — über den Gruppen */
        .ss-section-header {
            padding: 7px 14px 6px; background: #f1f5f9 !important; color: #0f172a;
            font-size: 11px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.8px;
            border-top: 2px solid #cbd5e1; border-bottom: 1px solid #e2e8f0;
        }
        .ss-section-header:first-child, .ss-occ-hint + .ss-section-header { border-top: none; }
        /* Zeile mit Hinweis darunter (data-hint, z. B. Sammelband + Seite) — die Liste ist oft schmal */
        .ss-hint-item { display: flex !important; flex-direction: column; gap: 2px; }
        .ss-opt-hint {
            color: #6b7280; font-size: 12px;
            overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
        }
        .searchable-select-option.ss-free-text { font-style: italic; color: #a16207; border-bottom: 1px solid #f1f5f9; }
    `;
    document.head.appendChild(style);
}

// ============================================================
// SEARCHABLE SELECT CLASS
// ============================================================

export class SearchableSelect {
    constructor(selectElement, options = {}) {
        if (!selectElement) {
            throw new Error('SearchableSelect: selectElement is required');
        }
        
        // Inject styles on first use
        injectStyles();
        
        this.selectElement = selectElement;
        this.options = {
            placeholder: options.placeholder || '– Select –',
            maxOptions: options.maxOptions || 100,
            onChange: options.onChange || null,
            dropdownParent: options.dropdownParent || null, // Container for dropdown (e.g., dialog)
            ...options
        };
        
        this.wrapper = null;
        this.searchInput = null;
        this.clearBtn = null;
        this.dropdown = null;
        this.allOptions = [];
        
        this._init();
    }
    
    _init() {
        if (this.selectElement.dataset.searchable === 'true') return;
        this.selectElement.dataset.searchable = 'true';
        
        // Create wrapper
        this.wrapper = document.createElement('div');
        this.wrapper.className = 'searchable-select-wrapper';
        this.selectElement.parentNode.insertBefore(this.wrapper, this.selectElement);
        
        // Create search input
        this.searchInput = document.createElement('input');
        this.searchInput.type = 'text';
        this.searchInput.className = 'searchable-select-input';
        this.searchInput.placeholder = this.options.placeholder;
        this.searchInput.autocomplete = 'off';
        
        // Create clear button
        this.clearBtn = document.createElement('button');
        this.clearBtn.type = 'button';
        this.clearBtn.className = 'searchable-select-clear';
        this.clearBtn.innerHTML = '×';
        this.clearBtn.title = 'Clear selection';
        
        // Create dropdown container
        this.dropdown = document.createElement('div');
        this.dropdown.className = 'searchable-select-dropdown';

        // If dropdownParent specified, append to wrapper (for dialogs)
        // Otherwise append to body for fixed positioning
        this.useFixedPosition = !this.options.dropdownParent;

        if (this.useFixedPosition) {
            document.body.appendChild(this.dropdown);
        }
        // else: dropdown will be added to wrapper after wrapper is assembled
        
        // Assemble wrapper
        this.wrapper.appendChild(this.searchInput);
        this.wrapper.appendChild(this.clearBtn);
        this.wrapper.appendChild(this.selectElement);
        this.selectElement.style.display = 'none';

        // If using custom parent (dialog), add dropdown to wrapper for proper stacking
        if (!this.useFixedPosition) {
            this.wrapper.appendChild(this.dropdown);
        }

        // Stop events on dropdown from bubbling to dialog backdrop
        this.dropdown.addEventListener('mousedown', (e) => e.stopPropagation());
        this.dropdown.addEventListener('click', (e) => e.stopPropagation());

        // Stop clicks on wrapper only when dropdown is open
        this.wrapper.addEventListener('click', (e) => {
            if (this.dropdown.classList.contains('open')) {
                e.stopPropagation();
            }
        });
        
        this._bindEvents();
        this.refresh();
    }
    
    /**
     * Position dropdown below the input
     */
    _positionDropdown() {
        // UI-Zoom (html { zoom: 0.85 }, styles/ui-zoom.css): getBoundingClientRect liefert sichtbare
        // Pixel, style.top/left werden aber noch mit dem Zoom multipliziert → durch den Faktor teilen,
        // sonst sitzt die Liste um 15 % versetzt oben links neben dem Feld.
        const zoom = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
        const r = this.searchInput.getBoundingClientRect();
        const rect = { top: r.top / zoom, bottom: r.bottom / zoom, left: r.left / zoom, width: r.width / zoom };

        if (this.useFixedPosition) {
            // Fixed positioning relative to viewport
            this.dropdown.style.position = 'fixed';
            const viewportHeight = window.innerHeight / zoom;
            const viewportWidth = window.innerWidth / zoom;
            const spaceBelow = viewportHeight - rect.bottom;
            const spaceAbove = rect.top;
            const dropdownHeight = Math.min(280, this.dropdown.scrollHeight || 280);

            const showAbove = spaceBelow < dropdownHeight && spaceAbove > spaceBelow;

            // Mindestens 420px breit (schmale Felder in mehrspaltigen Modalen), linksbuendig am Feld,
            // aber nie ueber den rechten Fensterrand hinaus.
            const width = Math.min(Math.max(rect.width, 420), viewportWidth - 16);
            const left = Math.max(8, Math.min(rect.left, viewportWidth - width - 8));
            this.dropdown.style.left = `${left}px`;
            this.dropdown.style.width = `${width}px`;
            this.dropdown.style.right = 'auto';

            if (showAbove) {
                this.dropdown.style.top = 'auto';
                this.dropdown.style.bottom = `${viewportHeight - rect.top + 2}px`;
                this.dropdown.style.maxHeight = `${Math.min(280, spaceAbove - 10)}px`;
            } else {
                this.dropdown.style.top = `${rect.bottom + 2}px`;
                this.dropdown.style.bottom = 'auto';
                this.dropdown.style.maxHeight = `${Math.min(280, spaceBelow - 10)}px`;
            }
        } else {
            // Absolute positioning relative to wrapper
            this.dropdown.style.position = 'absolute';
            this.dropdown.style.left = '0';
            this.dropdown.style.right = '0';
            this.dropdown.style.top = '100%';
            this.dropdown.style.marginTop = '2px';
            this.dropdown.style.width = '100%';
            this.dropdown.style.maxHeight = '200px';
        }
        this.dropdown.style.borderRadius = '0 0 8px 8px';
    }
    
    _bindEvents() {
        // Focus - show dropdown
        this.searchInput.addEventListener('focus', () => {
            this.wrapper.classList.add('is-focused');
            this.searchInput.select();
            // If selected value belongs to a group, pre-filter by that group
            // so the user sees sibling editions immediately
            const selVal = this.searchInput.dataset.selectedValue;
            const selOpt = selVal ? this.allOptions.find(o => o.type === 'option' && o.value === selVal) : null;
            const initialFilter = selOpt?.group || '';
            this._renderDropdown(initialFilter);
            this._positionDropdown();
            this.dropdown.classList.add('open');
        });
        
        // Input - filter
        this.searchInput.addEventListener('input', () => {
            this._renderDropdown(this.searchInput.value);
            this._positionDropdown();
            this.dropdown.classList.add('open');
        });
        
        // Blur - hide dropdown
        this.searchInput.addEventListener('blur', () => {
            setTimeout(() => {
                this.wrapper.classList.remove('is-focused');
                this.dropdown.classList.remove('open');
                
                const selectedValue = this.searchInput.dataset.selectedValue;
                if (selectedValue) {
                    const selected = this.allOptions.find(o => o.type === 'option' && o.value === selectedValue);
                    if (selected) {
                        this.searchInput.value = this._getDisplayText(selected);
                    }
                } else {
                    this.searchInput.value = '';
                }
            }, 200);
        });
        
        // Reposition on scroll/resize
        const repositionHandler = () => {
            if (this.dropdown.classList.contains('open')) {
                this._positionDropdown();
            }
        };
        window.addEventListener('scroll', repositionHandler, true);
        window.addEventListener('resize', repositionHandler);
        
        // Store handlers for cleanup
        this._repositionHandler = repositionHandler;
        
        // Keyboard navigation
        this.searchInput.addEventListener('keydown', (e) => {
            const options = this.dropdown.querySelectorAll('.searchable-select-option');
            const current = this.dropdown.querySelector('.searchable-select-option.highlighted');
            let index = Array.from(options).indexOf(current);
            
            if (e.key === 'ArrowDown') {
                e.preventDefault();
                if (current) current.classList.remove('highlighted');
                index = Math.min(index + 1, options.length - 1);
                if (options[index]) {
                    options[index].classList.add('highlighted');
                    options[index].scrollIntoView({ block: 'nearest' });
                }
            } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                if (current) current.classList.remove('highlighted');
                index = Math.max(index - 1, 0);
                if (options[index]) {
                    options[index].classList.add('highlighted');
                    options[index].scrollIntoView({ block: 'nearest' });
                }
            } else if (e.key === 'Enter') {
                e.preventDefault();
                // Ohne Markierung übernimmt Enter den Freitext (falls angeboten).
                const highlighted = this.dropdown.querySelector('.searchable-select-option.highlighted')
                    || this.dropdown.querySelector('.ss-free-text');
                if (highlighted?.dataset.freeText) {
                    this._selectFreeText(this.searchInput.value.trim());
                } else if (highlighted) {
                    this._selectOption(highlighted.dataset.value);
                }
            } else if (e.key === 'Escape') {
                this.dropdown.classList.remove('open');
                this.searchInput.blur();
            }
        });
        
        // Clear button
        this.clearBtn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            this.clear();
        });
    }
    
    _renderDropdown(filter = '') {
        const filterNorm = normalizeText(filter);
        // Wortweise Suche: jedes eingegebene Wort (auch nur ein Teil davon) muss irgendwo vorkommen —
        // in Titel, Komponist (steht im Label), Hinweis, Gruppe, Gesangbuch oder Tune, egal in welcher
        // Reihenfolge. „julian christmas“ findet „Christmas Psalm … – Julian Revie“.
        const tokens = filterNorm.split(/\s+/).filter(Boolean);
        const hit = (...fields) => {
            const hay = fields.map(f => normalizeText(f || '')).join(' ');
            return tokens.every(t => hay.includes(t));
        };
        const hasGroups = this.allOptions.some(o => o.type === 'group');
        const selVal = this.searchInput.dataset.selectedValue || '';
        let html = '';
        // Vorauswahl (data-occ, z. B. dem Sonntag zugeordnete Stuecke): ohne Suchtext nur diese zeigen,
        // ab dem ersten Buchstaben die ganze Liste.
        const occMode = !filterNorm && this.allOptions.some(o => o.type === 'option' && o.occ);
        // Sonderoptionen (Spoken, Omitted … = negative Sentinel-Werte) bleiben in der Vorauswahl immer sichtbar
        const occOk = (o) => !occMode || o.occ || o.value === selVal || Number(o.value) < 0;
        // data-search-only: erscheint erst mit Suchtext (die aktuelle Auswahl immer)
        const shown = (o) => occOk(o) && (!!filterNorm || !o.searchOnly || o.value === selVal);
        if (occMode) html += '<div class="ss-occ-hint">Assigned to this Sunday — type to search everything</div>';

        // Rubrik-Überschrift (data-section) vor dem ersten sichtbaren Eintrag eines Abschnitts
        let lastSection = '';
        const sectionHead = (sec) => {
            if (!sec || sec === lastSection) return '';
            lastSection = sec;
            return `<div class="ss-section-header">${escapeHtml(sec)}</div>`;
        };
        const plainOption = (o, isSel) => o.hint
            ? `<div class="searchable-select-option ss-hint-item${isSel ? ' selected' : ''}${o.disliked ? ' disliked' : ''}" data-value="${escapeHtml(o.value)}">
                   <span class="ss-hint-text">${escapeHtml(o.text)}</span><span class="ss-opt-hint" title="${escapeHtml(o.hint)}">${escapeHtml(o.hint)}</span>
               </div>`
            : `<div class="searchable-select-option${isSel ? ' selected' : ''}${o.disliked ? ' disliked' : ''}" data-value="${escapeHtml(o.value)}">${escapeHtml(o.text)}</div>`;

        if (hasGroups) {
            let currentGroupVisible = false;
            for (const item of this.allOptions) {
                if (item.type === 'group') {
                    const editionsInGroup = this.allOptions.filter(o => o.type === 'option' && o.group === item.label);
                    const groupMatches = !filterNorm || hit(item.label);
                    const edMatches = editionsInGroup.some(o => hit(item.label, o.text, o.hint, o.hymnal, o.tune));
                    currentGroupVisible = !filterNorm
                        ? (editionsInGroup.length ? editionsInGroup.some(shown) : !occMode)
                        : (groupMatches || edMatches);
                    if (currentGroupVisible) {
                        html += sectionHead(item.section);
                        html += `<div class="ss-group-header">
                            <span>${escapeHtml(item.label)}</span>
                            <span class="ss-group-badge">${item.count} ${escapeHtml(item.badge || 'editions')}</span>
                        </div>`;
                    }
                } else {
                    if (item.group && !currentGroupVisible) continue;
                    if (!shown(item)) continue;
                    if (filterNorm) {
                        const matches = hit(item.text, item.hint, item.group, item.hymnal, item.tune);
                        if (!matches) continue;
                    }
                    const isSel = item.value === selVal;
                    const disCls = item.disliked ? ' disliked' : '';
                    const hasEditionMeta = item.hymnal || item.tune;
                    if (item.group && hasEditionMeta) {
                        html += `<div class="searchable-select-option ss-edition-item${isSel ? ' selected' : ''}${disCls}" data-value="${escapeHtml(item.value)}">
                            <span class="ss-ed-arrow">↳</span>
                            <span class="ss-ed-title">${escapeHtml(item.title || item.text)}</span>
                            <span class="ss-ed-hymnal">${escapeHtml(item.hymnal || 'No hymnal')}</span>
                        </div>`;
                    } else if (item.group) {
                        // Gruppen-Untereintrag OHNE Hymnal/Tune-Metadaten (z.B. gregorianische
                        // Schola-Gesänge) → einfache lesbare Zeile mit Titel, eingerückt.
                        html += `<div class="searchable-select-option ss-sub-item${isSel ? ' selected' : ''}${disCls}" data-value="${escapeHtml(item.value)}">
                            <span class="ss-ed-arrow">↳</span>
                            <span class="ss-sub-text">${escapeHtml(item.text)}</span>
                        </div>`;
                    } else {
                        html += sectionHead(item.section) + plainOption(item, isSel);
                    }
                }
            }
        } else {
            const opts = this.allOptions.filter(o => o.type !== 'group');
            const filtered = filterNorm
                ? opts.filter(o => hit(o.text, o.hint))
                : opts.filter(shown);
            html += filtered.slice(0, this.options.maxOptions)
                .map(o => sectionHead(o.section) + plainOption(o, o.value === selVal)).join('');
        }

        // Freitext (opt-in via options.freeTextValue): Getipptes als Text übernehmen, solange es
        // keinem Eintrag exakt entspricht. Nur bei echter Eingabe — beim Fokus ist `filter` der
        // Gruppen-Vorfilter und weicht vom Eingabefeld ab.
        const typed = filter === this.searchInput.value ? String(filter || '').trim() : '';
        if (this.options.freeTextValue && typed
            && !this.allOptions.some(o => o.type === 'option' && normalizeText(o.text) === normalizeText(typed))) {
            html = `<div class="searchable-select-option ss-free-text" data-free-text="1">✎ Use “${escapeHtml(typed)}” as text</div>` + html;
        }

        this.dropdown.innerHTML = html || '<div class="ss-no-results">No results</div>';

        this.dropdown.querySelectorAll('.searchable-select-option').forEach(opt => {
            opt.addEventListener('mousedown', (e) => {
                e.preventDefault();
                e.stopPropagation();
                if (opt.dataset.freeText) this._selectFreeText(typed);
                else this._selectOption(opt.dataset.value);
            });
            opt.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
            });
        });
    }

    _selectOption(value) {
        const optData = this.allOptions.find(o => o.type === 'option' && o.value === value);
        const displayText = optData ? this._getDisplayText(optData) : value;
        this.selectElement.value = value;
        this.searchInput.value = displayText;
        this.searchInput.dataset.selectedValue = value;
        this.dropdown.classList.remove('open');
        
        if (value) {
            this.wrapper.classList.add('has-value');
        } else {
            this.wrapper.classList.remove('has-value');
        }
        
        // Trigger change event
        this.selectElement.dispatchEvent(new Event('change', { bubbles: true }));
        
        // Custom callback
        if (this.options.onChange) {
            this.options.onChange(value, displayText);
        }
    }
    
    /** Freitext als eigene <option> (value = options.freeTextValue) übernehmen und auswählen. */
    _selectFreeText(text) {
        if (!text || !this.options.freeTextValue) return;
        const value = String(this.options.freeTextValue);
        let opt = [...this.selectElement.options].find(o => o.value === value);
        if (!opt) {
            opt = document.createElement('option');
            opt.value = value;
            const placeholder = this.selectElement.querySelector(':scope > option[value=""]');
            if (placeholder) placeholder.after(opt); else this.selectElement.prepend(opt);
        }
        opt.textContent = text;
        const entry = this.allOptions.find(o => o.type === 'option' && o.value === value);
        if (entry) entry.text = text;
        else this.allOptions.unshift({ type: 'option', value, text, selected: false, group: null });
        this._selectOption(value);
    }

    // ============================================================
    // PUBLIC METHODS
    // ============================================================
    
    /**
     * Refresh options from the underlying select element
     */
    refresh() {
        this.allOptions = [];

        for (const child of this.selectElement.children) {
            if (child.tagName === 'OPTGROUP') {
                const groupLabel = child.label;
                const count = parseInt(child.dataset.count || child.children.length, 10);
                this.allOptions.push({ type: 'group', label: groupLabel, count, badge: child.dataset.badge || 'editions', section: child.dataset.section || '' });
                for (const opt of child.children) {
                    if (opt.tagName !== 'OPTION' || !opt.value) continue;
                    this.allOptions.push({
                        type: 'option', value: opt.value,
                        text: opt.textContent.trim(), selected: opt.selected,
                        group: groupLabel,
                        title: opt.dataset.title || '',
                        hymnal: opt.dataset.hymnal || '',
                        tune: opt.dataset.tune || '',
                        disliked: opt.dataset.disliked === '1',
                        occ: opt.dataset.occ === '1',
                        searchOnly: opt.dataset.searchOnly === '1',
                        hint: opt.dataset.hint || '',
                        closed: opt.dataset.closed || '',
                    });
                }
            } else if (child.tagName === 'OPTION') {
                if (!child.value) continue;
                this.allOptions.push({
                    type: 'option', value: child.value,
                    text: child.textContent.trim(), selected: child.selected,
                    group: null,
                    disliked: child.dataset.disliked === '1',
                    occ: child.dataset.occ === '1',
                    searchOnly: child.dataset.searchOnly === '1',
                    hint: child.dataset.hint || '',
                    section: child.dataset.section || '',
                });
            }
        }

        const selected = this.allOptions.find(o => o.type === 'option' && o.selected && o.value);
        this.searchInput.value = selected ? this._getDisplayText(selected) : '';
        this.searchInput.dataset.selectedValue = selected ? selected.value : '';

        if (selected?.value) this.wrapper.classList.add('has-value');
        else this.wrapper.classList.remove('has-value');
    }

    _getDisplayText(opt) {
        // Eigene Anzeige im geschlossenen Feld (data-closed), z. B. die Messvertonung statt „Holy"
        if (opt.closed) return opt.closed;
        if (opt.group && opt.hymnal) {
            return `${opt.group} — ${opt.hymnal}${opt.num ? ` #${opt.num}` : ''}`;
        }
        return opt.hint ? `${opt.text} · ${opt.hint}` : opt.text;
    }
    
    /**
     * Clear the selection
     */
    clear() {
        this.selectElement.value = '';
        this.searchInput.value = '';
        this.searchInput.dataset.selectedValue = '';
        this.wrapper.classList.remove('has-value');
        this.dropdown.classList.remove('open');
        
        this.selectElement.dispatchEvent(new Event('change', { bubbles: true }));
        
        if (this.options.onChange) {
            this.options.onChange('', '');
        }
    }
    
    /**
     * Set value programmatically
     */
    setValue(value) {
        this.selectElement.value = value;
        this.refresh();
    }
    
    /**
     * Get current value
     */
    getValue() {
        return this.selectElement.value;
    }
    
    /**
     * Enable the select
     */
    enable() {
        this.wrapper.classList.remove('disabled');
    }
    
    /**
     * Disable the select
     */
    disable() {
        this.wrapper.classList.add('disabled');
    }
    
    /**
     * Check if disabled
     */
    isDisabled() {
        return this.wrapper.classList.contains('disabled');
    }
    
    /**
     * Destroy and restore original select
     */
    destroy() {
        // Remove dropdown from body
        if (this.dropdown && this.dropdown.parentNode) {
            this.dropdown.remove();
        }
        
        // Remove event listeners
        if (this._repositionHandler) {
            window.removeEventListener('scroll', this._repositionHandler, true);
            window.removeEventListener('resize', this._repositionHandler);
        }
        
        // Restore original select
        if (this.wrapper && this.wrapper.parentNode) {
            this.wrapper.parentNode.insertBefore(this.selectElement, this.wrapper);
            this.wrapper.remove();
        }
        this.selectElement.style.display = '';
        this.selectElement.dataset.searchable = '';
    }
}

// ============================================================
// FACTORY FUNCTION (for convenience)
// ============================================================

/**
 * Create a SearchableSelect from a select element
 * @param {HTMLSelectElement|string} selector - Element or CSS selector
 * @param {Object} options - Configuration options
 * @returns {SearchableSelect}
 */
export function createSearchableSelect(selector, options = {}) {
    const element = typeof selector === 'string' 
        ? document.querySelector(selector) 
        : selector;
    
    if (!element) {
        logger.warn('SearchableSelect: Element not found:', selector);
        return null;
    }
    
    return new SearchableSelect(element, options);
}

