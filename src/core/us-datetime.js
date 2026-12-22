/**
 * /src/core/us-datetime.js
 *
 * US-format date and time inputs (MM/DD/YYYY, HH:MM AM/PM) without relying on
 * browser locale. Replaces native <input type="date|time"> pickers, whose UI
 * format depends on the OS/browser locale and caused 12h/24h ambiguity bugs
 * (e.g. funeral saved as 00:30 instead of 12:30).
 *
 * Features:
 *   - Auto-formats digits as user types: 06122026 -> 06/12/2026, 1230 -> 12:30
 *   - Click date input -> popup calendar (month grid, prev/next nav)
 *   - Time input: Arrow Up/Down toggles AM/PM
 *
 * Public API:
 *   - parseUsDate('05/12/2026')   -> '2026-05-12' (ISO) or null
 *   - formatUsDate('2026-05-12')  -> '05/12/2026'
 *   - parseUsTime('12:30 PM')     -> '12:30' (24h) or null
 *   - formatUsTime('14:30')       -> '2:30 PM'
 *   - attachUsDateInput(input)    -> controller { getValue, setValue, refresh }
 *   - attachUsTimeInput(input)    -> controller { getValue, setValue, refresh }
 */

import { isDay, dayOf, dayParts, daysInMonth, weekdayOf, firstDayOfMonth, addMonthsToMonth, parishToday, parishMonth, parishYear, formatDay, formatMonth } from './parish-time.js';

(function ensureStylesheet() {
    if (typeof document === 'undefined') return;
    if (document.getElementById('us-datetime-css')) return;
    const v = document.querySelector('meta[name="app-version"]')?.content || Date.now();
    const link = document.createElement('link');
    link.id = 'us-datetime-css';
    link.rel = 'stylesheet';
    link.href = `/src/core/us-datetime.css?v=${v}`;
    document.head.appendChild(link);
})();

/**
 * Parse MM/DD/YYYY (also M/D/YY, MM-DD-YYYY, MM.DD.YYYY) -> YYYY-MM-DD.
 * 2-digit years: 00-49 -> 20xx, 50-99 -> 19xx. Any other year below 1000 is refused (the server
 * does not take year 0, and "0026" is a typo, not the year 26).
 * @param {string} str
 * @returns {string|null} ISO date or null when invalid
 */
export function parseUsDate(str) {
    if (!str) return null;
    const trimmed = String(str).trim();
    if (!trimmed) return null;

    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return isDay(trimmed) && trimmed >= '1000' ? trimmed : null;

    const m = trimmed.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})$/);
    if (!m) return null;

    let mm = parseInt(m[1], 10);
    let dd = parseInt(m[2], 10);
    let yyyy = parseInt(m[3], 10);

    if (m[3].length === 2) yyyy += yyyy < 50 ? 2000 : 1900;
    else if (yyyy < 1000) return null;
    if (mm < 1 || mm > 12 || dd < 1 || dd > 31) return null;

    const iso = dayOf(yyyy, mm, dd);
    return isDay(iso) ? iso : null;
}

/**
 * Format ISO date (YYYY-MM-DD) as MM/DD/YYYY.
 * @param {string} iso
 * @returns {string}
 */
export function formatUsDate(iso) {
    if (!iso) return '';
    const day = String(iso).split('T')[0];
    return isDay(day) ? formatDay(day, 'us') : '';
}

/**
 * Parse "12:30 PM" / "1:30pm" / "13:30" / "12:30:00" -> HH:MM (24h).
 * AM/PM optional: bare numbers are interpreted as 24h.
 * @param {string} str
 * @returns {string|null} 24h time HH:MM or null
 */
export function parseUsTime(str) {
    if (!str) return null;
    const trimmed = String(str).trim().toUpperCase();
    if (!trimmed) return null;

    const m = trimmed.match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM|A|P)?$/);
    if (!m) return null;

    let hh = parseInt(m[1], 10);
    const mm = parseInt(m[2], 10);
    const ap = m[3] ? m[3][0] : null;

    if (mm < 0 || mm > 59) return null;

    if (ap === null) {
        if (hh < 0 || hh > 23) return null;
    } else {
        if (hh < 1 || hh > 12) return null;
        if (ap === 'A') hh = (hh === 12) ? 0 : hh;
        else hh = (hh === 12) ? 12 : hh + 12;
    }

    return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

/**
 * Format 24h time (HH:MM or HH:MM:SS) as "12:30 PM".
 * @param {string} time24
 * @returns {string}
 */
export function formatUsTime(time24) {
    if (!time24) return '';
    const parts = String(time24).split(':');
    const h = parseInt(parts[0], 10);
    const m = parseInt(parts[1], 10);
    if (isNaN(h) || isNaN(m)) return '';
    const period = h >= 12 ? 'PM' : 'AM';
    const dh = h % 12 || 12;
    return `${dh}:${String(m).padStart(2, '0')} ${period}`;
}

/**
 * Auto-format a partially-typed date string to MM/DD/YYYY.
 * Strips non-digits, inserts slashes after pos 2 and 4. Skips when the value
 * already looks like an ISO date or contains a dash (likely paste).
 */
function autoFormatDateInput(value) {
    if (!value) return '';
    if (value.includes('-')) return value;
    const digits = value.replace(/\D/g, '').slice(0, 8);
    if (digits.length <= 2) return digits;
    if (digits.length <= 4) return `${digits.slice(0, 2)}/${digits.slice(2)}`;
    return `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4)}`;
}

/**
 * Auto-format a partially-typed time string to HH:MM (+ optional AM/PM).
 * Pulls digits + optional A/P out, inserts colon after pos 2.
 */
function autoFormatTimeInput(value) {
    if (!value) return '';
    const upper = String(value).toUpperCase();
    const apMatch = upper.match(/([AP])M?$/);
    const ap = apMatch ? apMatch[1] : null;
    const digits = upper.replace(/[^0-9]/g, '').slice(0, 4);
    let out;
    if (digits.length === 0) out = '';
    else if (digits.length <= 2) out = digits;
    else out = `${digits.slice(0, 2)}:${digits.slice(2)}`;
    if (ap && digits.length >= 1) out = `${out} ${ap}M`;
    return out;
}

const WEEKDAY_LABELS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];

let activeCalendar = null;

function closeActiveCalendar() {
    if (!activeCalendar) return;
    activeCalendar.popup.remove();
    document.removeEventListener('mousedown', activeCalendar.onOutside, true);
    document.removeEventListener('keydown', activeCalendar.onKey, true);
    window.removeEventListener('resize', activeCalendar.reposition);
    window.removeEventListener('scroll', activeCalendar.reposition, true);
    activeCalendar = null;
}

function openCalendarPopup(input, onPick) {
    closeActiveCalendar();

    // The month on view, 'YYYY-MM': the one of the field's day, else this month in the parish
    const initial = parseUsDate(input.value);
    let viewMonth = initial ? initial.slice(0, 7) : parishMonth();

    const popup = document.createElement('div');
    popup.className = 'us-cal-popup';
    popup.setAttribute('role', 'dialog');
    popup.style.cssText = 'position:fixed;z-index:999999;width:280px;background:#fff;border:1px solid #e5e7eb;border-radius:10px;box-shadow:0 10px 30px rgba(0,0,0,0.18);padding:10px;color:#1f2937;font-family:inherit;user-select:none;';
    // In einen offenen <dialog> (Top-Layer) hängen, sonst läge das Popup dahinter.
    const popupHost = input.closest('dialog[open]') || document.body;
    popupHost.appendChild(popup);

    function render() {
        const first = firstDayOfMonth(viewMonth);
        const { year, month } = dayParts(first);   // month 1-12
        const firstDay = weekdayOf(first);
        const monthDays = daysInMonth(year, month);
        const todayIso = parishToday();
        const selectedIso = parseUsDate(input.value);

        let html = `
            <div class="us-cal-header">
                <button type="button" class="us-cal-nav" data-nav="prev" aria-label="Previous month">‹</button>
                <span class="us-cal-title">${formatMonth(viewMonth)}</span>
                <button type="button" class="us-cal-nav" data-nav="next" aria-label="Next month">›</button>
            </div>
            <div class="us-cal-weekdays">
                ${WEEKDAY_LABELS.map(w => `<span>${w}</span>`).join('')}
            </div>
            <div class="us-cal-grid">`;

        for (let i = 0; i < firstDay; i++) html += `<span class="us-cal-day us-cal-empty"></span>`;
        for (let d = 1; d <= monthDays; d++) {
            const iso = dayOf(year, month, d);
            const classes = ['us-cal-day'];
            if (iso === todayIso) classes.push('us-cal-today');
            if (iso === selectedIso) classes.push('us-cal-selected');
            html += `<button type="button" class="${classes.join(' ')}" data-iso="${iso}">${d}</button>`;
        }
        html += `</div>
            <div class="us-cal-footer">
                <button type="button" class="us-cal-btn" data-action="today">Today</button>
                <button type="button" class="us-cal-btn" data-action="clear">Clear</button>
            </div>`;

        popup.innerHTML = html;

        popup.querySelector('[data-nav="prev"]').onclick = (e) => {
            e.stopPropagation();
            viewMonth = addMonthsToMonth(viewMonth, -1);
            render();
        };
        popup.querySelector('[data-nav="next"]').onclick = (e) => {
            e.stopPropagation();
            viewMonth = addMonthsToMonth(viewMonth, 1);
            render();
        };
        popup.querySelectorAll('.us-cal-day[data-iso]').forEach(btn => {
            btn.onclick = (e) => {
                e.stopPropagation();
                onPick(btn.dataset.iso);
                closeActiveCalendar();
            };
        });
        popup.querySelector('[data-action="today"]').onclick = (e) => {
            e.stopPropagation();
            onPick(todayIso);
            closeActiveCalendar();
        };
        popup.querySelector('[data-action="clear"]').onclick = (e) => {
            e.stopPropagation();
            onPick(null);
            closeActiveCalendar();
        };
    }

    function reposition() {
        const rect = input.getBoundingClientRect();
        const popupHeight = popup.offsetHeight || 300;
        const spaceBelow = window.innerHeight - rect.bottom;
        const top = (spaceBelow < popupHeight + 8 && rect.top > popupHeight + 8)
            ? rect.top - popupHeight - 4
            : rect.bottom + 4;
        popup.style.top = `${top}px`;
        popup.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - 296))}px`;
    }

    function onOutside(e) {
        if (popup.contains(e.target) || e.target === input) return;
        closeActiveCalendar();
    }

    function onKey(e) {
        if (e.key === 'Escape') {
            e.stopPropagation();
            closeActiveCalendar();
        }
    }

    activeCalendar = { popup, onOutside, onKey, reposition };
    render();
    reposition();
    document.addEventListener('mousedown', onOutside, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', reposition);
    window.addEventListener('scroll', reposition, true);
}

const NULL_PREVIEW = { textContent: '', classList: { add() {}, remove() {} }, dataset: {} };

function ensurePreviewElement(input, showPreview = true) {
    if (!input || !showPreview) return NULL_PREVIEW;
    const id = input.id || '';
    const sibling = input.nextElementSibling;
    if (sibling && sibling.classList?.contains('us-input-preview')) return sibling;

    const preview = document.createElement('span');
    preview.className = 'us-input-preview';
    if (id) preview.dataset.for = id;
    input.insertAdjacentElement('afterend', preview);
    return preview;
}

/**
 * Wire a <input type="text"> as a US-date input.
 * Adds placeholder, validation classes and a live "✓ May 12, 2026" preview.
 * @param {HTMLInputElement} input
 * @param {{ initial?: string, onChange?: (iso: string|null) => void, required?: boolean }} [options]
 * @returns {{ getValue: () => string|null, setValue: (iso: string|null) => void, refresh: () => void } | null}
 */
export function attachUsDateInput(input, options = {}) {
    if (!input) return null;

    input.type = 'text';
    input.classList.add('us-date-input');
    input.setAttribute('placeholder', 'MM/DD/YYYY');
    input.setAttribute('inputmode', 'numeric');
    input.setAttribute('autocomplete', 'off');
    input.setAttribute('maxlength', '10');

    const preview = ensurePreviewElement(input, options.showPreview !== false);

    function update() {
        const raw = input.value.trim();
        const iso = parseUsDate(raw);
        if (raw && !iso) {
            preview.textContent = '✗ Use MM/DD/YYYY';
            preview.classList.add('error');
            preview.classList.remove('success');
            input.classList.add('invalid');
            input.classList.remove('valid');
        } else if (iso) {
            const label = formatDay(iso, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
            preview.textContent = `✓ ${label}`;
            preview.classList.add('success');
            preview.classList.remove('error');
            input.classList.add('valid');
            input.classList.remove('invalid');
        } else {
            preview.textContent = '';
            preview.classList.remove('success', 'error');
            input.classList.remove('valid', 'invalid');
        }
        if (typeof options.onChange === 'function') options.onChange(iso);
    }

    input.addEventListener('input', (e) => {
        if (e.inputType !== 'deleteContentBackward' && e.inputType !== 'deleteContentForward') {
            const formatted = autoFormatDateInput(input.value);
            if (formatted !== input.value) {
                input.value = formatted;
                input.setSelectionRange(formatted.length, formatted.length);
            }
        }
        update();
    });
    input.addEventListener('blur', () => {
        const iso = parseUsDate(input.value);
        if (iso) input.value = formatUsDate(iso);
        update();
    });

    const openPicker = (e) => {
        e?.stopPropagation();
        openCalendarPopup(input, (iso) => {
            input.value = iso ? formatUsDate(iso) : '';
            update();
            input.focus();
        });
    };
    input.addEventListener('click', openPicker);
    input.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowDown' && e.altKey) {
            e.preventDefault();
            openPicker();
        }
    });

    if (options.initial) {
        input.value = formatUsDate(options.initial);
    } else if (input.value && /^\d{4}-\d{2}-\d{2}/.test(input.value)) {
        input.value = formatUsDate(input.value);
    }
    update();

    return {
        getValue: () => parseUsDate(input.value),
        setValue: (iso) => {
            input.value = iso ? formatUsDate(iso) : '';
            update();
        },
        refresh: update
    };
}

/**
 * Geburtstag: Jahr optional. Ohne Jahr speichert die App BIRTHDAY_NO_YEAR (1904 — ein Schaltjahr,
 * damit auch der 29.02. geht); Jahre bis einschliesslich 1904 gelten als „unbekannt" und werden
 * nicht angezeigt. Benutzer.Geburtstag bleibt eine DATE-Spalte.
 */
export const BIRTHDAY_NO_YEAR = 1904;

/** Hat dieser Geburtstag ein echtes Jahr? */
function birthdayHasYear(iso) {
    const y = parseInt(String(iso || '').slice(0, 4), 10);
    return y > BIRTHDAY_NO_YEAR;
}

/** ISO → „01/29" bzw. „01/29/1990" (Eingabeformat). */
function formatBirthdayInput(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
    if (!m) return '';
    return birthdayHasYear(iso) ? `${m[2]}/${m[3]}/${m[1]}` : `${m[2]}/${m[3]}`;
}

/** „1/29", „01/29/1990", „1-29" → ISO (ohne Jahr: BIRTHDAY_NO_YEAR). Ungueltig → null. */
export function parseBirthday(raw) {
    const m = /^(\d{1,2})[\/.-](\d{1,2})(?:[\/.-](\d{4}))?$/.exec(String(raw || '').trim());
    if (!m) return null;
    const month = +m[1], day = +m[2];
    const year = m[3] ? +m[3] : BIRTHDAY_NO_YEAR;
    const iso = dayOf(year, month, day);
    if (!isDay(iso)) return null;
    if (m[3] && (year <= BIRTHDAY_NO_YEAR || year > parishYear())) return null;
    return iso;
}

/**
 * Wire a <input type="text"> as a birthday input: MM/DD or MM/DD/YYYY (year optional).
 * @param {HTMLInputElement} input
 * @param {{ initial?: string }} [options]
 * @returns {{ getValue: () => string|null, setValue: (iso: string|null) => void, refresh: () => void } | null}
 */
export function attachBirthdayInput(input, options = {}) {
    if (!input) return null;
    input.type = 'text';
    input.classList.add('us-date-input');
    input.setAttribute('placeholder', 'MM/DD (year optional)');
    input.setAttribute('inputmode', 'numeric');
    input.setAttribute('autocomplete', 'off');
    input.setAttribute('maxlength', '10');
    const preview = ensurePreviewElement(input, options.showPreview !== false);

    function update() {
        const raw = input.value.trim();
        const iso = parseBirthday(raw);
        input.classList.toggle('invalid', !!raw && !iso);
        input.classList.toggle('valid', !!iso);
        preview.classList.toggle('error', !!raw && !iso);
        preview.classList.toggle('success', !!iso);
        if (raw && !iso) preview.textContent = '✗ Use MM/DD or MM/DD/YYYY';
        else if (iso) {
            preview.textContent = '✓ ' + formatDay(iso,
                birthdayHasYear(iso) ? { month: 'long', day: 'numeric', year: 'numeric' } : { month: 'long', day: 'numeric' });
        } else preview.textContent = '';
    }
    input.addEventListener('input', update);
    input.addEventListener('blur', () => { const iso = parseBirthday(input.value); if (iso) input.value = formatBirthdayInput(iso); update(); });
    input.value = formatBirthdayInput(options.initial || input.value);
    update();
    return {
        getValue: () => parseBirthday(input.value),
        setValue: (iso) => { input.value = formatBirthdayInput(iso); update(); },
        refresh: update,
    };
}

/**
 * Wire a <input type="text"> as a US-time input.
 * @param {HTMLInputElement} input
 * @param {{ initial?: string, onChange?: (t24: string|null) => void, required?: boolean }} [options]
 * @returns {{ getValue: () => string|null, setValue: (t24: string|null) => void, refresh: () => void } | null}
 */
export function attachUsTimeInput(input, options = {}) {
    if (!input) return null;

    input.type = 'text';
    input.classList.add('us-time-input');
    input.setAttribute('placeholder', 'HH:MM AM/PM');
    input.setAttribute('autocomplete', 'off');
    input.setAttribute('maxlength', '10');

    const preview = ensurePreviewElement(input, options.showPreview !== false);

    function update() {
        const raw = input.value.trim();
        const t24 = parseUsTime(raw);
        if (raw && !t24) {
            preview.textContent = '✗ e.g. 12:30 PM';
            preview.classList.add('error');
            preview.classList.remove('success');
            input.classList.add('invalid');
            input.classList.remove('valid');
        } else if (t24) {
            preview.textContent = `✓ ${t24} (24h)`;
            preview.classList.add('success');
            preview.classList.remove('error');
            input.classList.add('valid');
            input.classList.remove('invalid');
        } else {
            preview.textContent = '';
            preview.classList.remove('success', 'error');
            input.classList.remove('valid', 'invalid');
        }
        if (typeof options.onChange === 'function') options.onChange(t24);
    }

    input.addEventListener('input', (e) => {
        if (e.inputType !== 'deleteContentBackward' && e.inputType !== 'deleteContentForward') {
            const formatted = autoFormatTimeInput(input.value);
            if (formatted !== input.value) {
                input.value = formatted;
                input.setSelectionRange(formatted.length, formatted.length);
            }
        }
        update();
    });
    input.addEventListener('blur', () => {
        const t24 = parseUsTime(input.value);
        if (t24) input.value = formatUsTime(t24);
        update();
    });
    input.addEventListener('keydown', (e) => {
        if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
        const t24 = parseUsTime(input.value);
        if (!t24) return;
        e.preventDefault();
        const [hStr, mStr] = t24.split(':');
        const h = parseInt(hStr, 10);
        const flipped = (h + 12) % 24;
        const newT24 = `${String(flipped).padStart(2, '0')}:${mStr}`;
        input.value = formatUsTime(newT24);
        update();
    });

    if (options.initial) {
        input.value = formatUsTime(options.initial);
    } else if (input.value && /^\d{2}:\d{2}/.test(input.value)) {
        input.value = formatUsTime(input.value);
    }
    update();

    return {
        getValue: () => parseUsTime(input.value),
        setValue: (t24) => {
            input.value = t24 ? formatUsTime(t24) : '';
            update();
        },
        refresh: update
    };
}
