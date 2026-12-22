/**
 * /src/core/utils.js
 * Zentrale Utility-Funktionen für die gesamte Anwendung
 *
 * Nutzung:
 * import { $, $$, escapeHtml, formatMoney } from '/src/core/utils.js';
 * Tage und Zeiten: /src/core/parish-time.js.
 */

// ============================================================
// DOM SELECTORS
// ============================================================

/**
 * Shorthand für document.querySelector
 * @param {string} selector - CSS Selector
 * @returns {Element|null}
 */
export const $ = (selector) => document.querySelector(selector);

/**
 * Shorthand für document.querySelectorAll
 * @param {string} selector - CSS Selector
 * @returns {NodeList}
 */
export const $$ = (selector) => document.querySelectorAll(selector);

// ============================================================
// STRING UTILITIES
// ============================================================

/**
 * Escaped HTML-Sonderzeichen um XSS zu verhindern
 * @param {string} text - Zu escapender Text
 * @returns {string} - Escaped Text
 */
export function escapeHtml(text) {
    if (!text) return '';
    const div = document.createElement('div');
    div.textContent = text;
    // Quotes zusätzlich escapen — macht escapeHtml auch in Attribut-Kontexten sicher
    return div.innerHTML.replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

/**
 * Normalisiert Text für Suche (lowercase, ohne Akzente, ohne Interpunktion).
 * Apostrophe fallen weg, uebrige Interpunktion (Komma, Punkt, Bindestrich, Klammern, ...) wird zu
 * Leerzeichen reduziert — so matcht "St. Mary's" einen Titel "St Marys",
 * und ein gesuchtes "Ave Maria" auch einen Eintrag wie "Ave, Maria!".
 * @param {string} str - Zu normalisierender Text
 * @returns {string} - Normalisierter Text
 */
export function normalizeText(str) {
    if (str === null || str === undefined || str === '') return '';
    // DB-Spalten wie Works."Hymnal Number" (BIGINT) kommen als JS-Number an;
    // ohne String-Cast würde .toLowerCase() werfen.
    return String(str)
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        // Apostrophe ganz weg (nicht zu Leerzeichen): „gods" findet „God's"
        .replace(/['\u2018\u2019\u02bc`\u00b4]/g, '')
        .replace(/[^\p{L}\p{N}\s]/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

// ============================================================
// DATE & TIME
// ============================================================
// Days, times and moments of the parish: /src/core/parish-time.js.

/**
 * Zero-pad auf 2 Stellen — das häufigste Build-Block-Muster in der App.
 * @param {number|string} n
 * @returns {string}
 */
export const pad2 = (n) => String(n).padStart(2, '0');

/**
 * Baut einen `YYYY-MM`-String aus Jahr+Monat (1-basiert).
 * Ersetzt `${year}-${String(month).padStart(2,'0')}`-Duplikate.
 * @param {number} year - 4-stellig
 * @param {number} month - 1–12
 * @returns {string}
 */
export const ymToString = (year, month) => `${year}-${pad2(month)}`;

/**
 * Baut einen `YYYY-MM-DD`-String aus Jahr+Monat+Tag (1-basiert).
 * @param {number} year
 * @param {number} month - 1–12
 * @param {number} day - 1–31
 * @returns {string}
 */
export const ymdToString = (year, month, day) => `${year}-${pad2(month)}-${pad2(day)}`;

// ============================================================
// NUMBER & CURRENCY FORMATTING
// ============================================================

/**
 * Formatiert Zahl als USD-Währung
 * @param {number|string} amount - Betrag
 * @returns {string} - Formatierter Betrag (z.B. "$1,234.56")
 */
export function formatMoney(amount) {
    return '$' + parseFloat(amount || 0).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

// ============================================================
// VALIDATION UTILITIES
// ============================================================

/**
 * Prüft ob ein String eine gültige E-Mail-Adresse ist
 * @param {string} email - E-Mail-Adresse
 * @returns {boolean}
 */
export function isValidEmail(email) {
    if (!email) return false;
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    return emailRegex.test(email);
}

/**
 * Formatiert eine Telefonnummer im US-Format: +1 (123) 456-7890.
 * Tolerant für teilweise Eingaben (Live-Formatierung beim Tippen) und
 * ausländische Nummern (mehr/weniger als 10 nationale Ziffern → roh mit +).
 * Leere Eingabe → leerer String.
 * @param {string} value
 * @returns {string}
 */
export function formatUsPhone(value) {
    if (!value) return '';
    let digits = String(value).replace(/\D/g, '');
    // Führende US-Landesvorwahl "1" abtrennen. US-Vorwahlen beginnen nie mit 1,
    // und unsere eigene "+1"-Ausgabe bringt die 1 bei jeder erneuten Eingabe mit —
    // ohne dieses Abtrennen würde sich bei jedem Tastendruck eine 1 ansammeln.
    if (digits.startsWith('1')) digits = digits.slice(1);
    if (!digits) return '';
    if (digits.length > 10) {
        // Nicht-US / internationale Nummer: nur mit + voranstellen
        return '+' + digits;
    }
    const area = digits.slice(0, 3);
    const prefix = digits.slice(3, 6);
    const line = digits.slice(6, 10);
    let out = '+1';
    if (area) out += ` (${area}`;
    if (area.length === 3) out += ')';
    if (prefix) out += ` ${prefix}`;
    if (line) out += `-${line}`;
    return out;
}

/**
 * Prüft ob ein Wert leer ist (null, undefined, leerer String)
 * @param {*} value - Zu prüfender Wert
 * @returns {boolean}
 */
export function isEmpty(value) {
    return value === null || value === undefined || value === '';
}

// ============================================================
// OBJECT & ARRAY UTILITIES
// ============================================================

/**
 * Holt einen Wert sicher aus einem Record (unterstützt fields.key und key)
 * @param {object} record - Datenobjekt
 * @param {string} key - Schlüssel
 * @param {*} defaultValue - Standardwert wenn nicht gefunden
 * @returns {*} - Wert oder Standardwert
 */
export function getField(record, key, defaultValue = '') {
    if (!record) return defaultValue;
    return record.fields?.[key] ?? record[key] ?? defaultValue;
}

/**
 * Debounce-Funktion für Event-Handler
 * @param {Function} func - Zu debouncende Funktion
 * @param {number} wait - Wartezeit in ms
 * @returns {Function} - Debounced Funktion
 */
export function debounce(func, wait = 300) {
    let timeout;
    return function executedFunction(...args) {
        const later = () => {
            clearTimeout(timeout);
            func(...args);
        };
        clearTimeout(timeout);
        timeout = setTimeout(later, wait);
    };
}

// ============================================================
// LOCALSTORAGE SYNC UTILITIES
// ============================================================

