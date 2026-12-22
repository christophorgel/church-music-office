/**
 * /modules/Budget/budget-shared.js
 * Gemeinsame Helfer der Budget-Teilmodule (Budget, CheckRequest, ReimbursementDrafts,
 * ReimbursementForm, FinancialReport, BudgetPlanning).
 *
 * - apiJson(): Schreib-/Lese-Request, der bei !res.ok WIRFT (Server-Meldung als Text).
 *   Den dataService-Cache pflegt der zentrale fetch-interceptor nach jedem bestätigten
 *   db-proxy-Write selbst — Module pushen deshalb NICHT mehr lokal in die Listen.
 * - loadScriptOnce() / ensureJsPDF(): CDN-Skripte genau einmal laden (Promise je URL).
 * - Payroll: automatische Zeilen (Payments-Abgleich) erkennen und schützen.
 * - Genehmigtes Budget je akademischem Jahr (finalisierte Jahresplanung).
 * - Buchungsdatum für die laufende Saison (akademisches Jahr: /src/core/academic-year.js).
 */

import { academicYear } from '/src/core/academic-year.js';
import { parishToday } from '/src/core/parish-time.js';

// ============================================================
// REQUESTS
// ============================================================

/**
 * JSON-Request, der bei HTTP-Fehlern wirft (403/409/429/500 …) — statt still weiterzulaufen.
 * @returns {Promise<any>} geparste Antwort (oder {} bei leerem Body)
 */
export async function apiJson(url, { method = 'GET', body, headers = {} } = {}) {
    const res = await fetch(url, {
        method,
        credentials: 'same-origin',
        headers: body !== undefined ? { 'Content-Type': 'application/json', ...headers } : headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let data = {};
    try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
    if (!res.ok || data?.success === false || data?.status === 'error') {
        const msg = data?.error || data?.message
            || (res.status === 403 ? 'Not allowed' : res.status === 429 ? 'Too many requests — please wait a minute' : `HTTP ${res.status}`);
        const err = new Error(msg);
        err.status = res.status;
        throw err;
    }
    return data;
}

/** Neue ID aus einer db-proxy-POST-Antwort ({id} oder {data:[{id}]}/{data:{id}}). */
export function insertedId(result) {
    return result?.id ?? result?.data?.id ?? (Array.isArray(result?.data) ? result.data[0]?.id : null) ?? null;
}

// ============================================================
// SKRIPTE (jsPDF, autotable, html2canvas, pdf-lib …)
// ============================================================

const scriptPromises = new Map();

/** Lädt ein Skript genau einmal — auch wenn zwei Aufrufer gleichzeitig warten. */
export function loadScriptOnce(src) {
    if (scriptPromises.has(src)) return scriptPromises.get(src);
    const p = new Promise((resolve, reject) => {
        const el = document.createElement('script');
        el.src = src;
        el.onload = () => resolve();
        el.onerror = () => { scriptPromises.delete(src); reject(new Error(`Could not load ${src}`)); };
        document.head.appendChild(el);
    });
    scriptPromises.set(src, p);
    return p;
}

export const CDN = {
    jspdf: 'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js',
    autotable: 'https://cdnjs.cloudflare.com/ajax/libs/jspdf-autotable/3.8.2/jspdf.plugin.autotable.min.js',
};

/** jsPDF-Konstruktor; mit autotable: true zusätzlich das Tabellen-Plugin (unabhängig geprüft). */
export async function ensureJsPDF({ autotable = false } = {}) {
    if (!window.jspdf?.jsPDF) await loadScriptOnce(CDN.jspdf);
    if (autotable && !window.jspdf?.jsPDF?.API?.autoTable) await loadScriptOnce(CDN.autotable);
    if (!window.jspdf?.jsPDF) throw new Error('PDF library could not be loaded');
    return window.jspdf.jsPDF;
}

// ============================================================
// PAYROLL (automatische Zeilen aus Timesheets: genehmigte Stundenzettel/Check Requests)
// ============================================================

/** Subkategorien, in die Timesheets bucht — nie löschen/umbenennen. */
export const PAYROLL_SUB_NAMES = ['section leaders', 'cantors', 'organists', 'extra services'];

export function isPayrollSubCategory(sub) {
    return PAYROLL_SUB_NAMES.includes(String(sub?.name || '').trim().toLowerCase());
}

/**
 * Automatische Payroll-Zeile? Gebucht von Timesheets beim Genehmigen („Timesheet: …") —
 * Beschreibung, Betrag, Datum und Subkategorie kommen aus dem genehmigten Zettel, im Budget
 * nur Paid/Notiz änderbar. (Alt: „Payroll: … [DiensteID:HH:MM]" aus dem früheren Payments-Modul.)
 */
export function isAutoPayrollLine(item) {
    const desc = String(item?.Beschreibung ?? item?.description ?? '');
    if (desc.startsWith('Timesheet:')) return true;
    const m = /\[(\d+):\d{2}:\d{2}(?::\d{2})?\]\s*$/.exec(desc);
    return desc.startsWith('Payroll:') && !!m && Number(m[1]) > 0;
}

/**
 * Outstanding: Buchungen eines Timesheets / Check Requests sind EIN Scheck → eine Zeile (26.10.2026).
 * Schlüssel aus Notiz „Timesheet #12" / „Check request #12" (api/timesheets-lib.php tsBookSheet).
 * Liefert [{ key, items }] in der Reihenfolge des ersten Vorkommens; andere Items je allein (key null).
 */
export function groupPayrollChecks(items) {
    const out = [], byKey = new Map();
    for (const it of items) {
        const desc = String(it?.Beschreibung ?? '');
        const m = desc.startsWith('Timesheet:') && /^(Timesheet|Check request) #(\d+)$/.exec(String(it?.Notiz ?? '').trim());
        if (!m) { out.push({ key: null, items: [it] }); continue; }
        const key = `${m[1]} #${m[2]}`;
        let g = byKey.get(key);
        if (!g) { g = { key, items: [] }; byKey.set(key, g); out.push(g); }
        g.items.push(it);
    }
    return out;
}

/** Beschreibung einer Scheck-Gruppe: „Timesheet: Name — 14 entries". */
export function payrollCheckLabel(group) {
    const first = String(group.items[0]?.Beschreibung ?? '');
    const name = first.replace(/^Timesheet:\s*/, '').split(' — ')[0].trim();
    const kind = group.key.startsWith('Check request') ? 'Check request' : 'Timesheet';
    const n = group.items.length;
    return `${kind}: ${name} — ${n} ${n === 1 ? 'entry' : 'entries'}`;
}

// ============================================================
// GENEHMIGTES BUDGET JE JAHR
// ============================================================

/**
 * Genehmigte Beträge je Budget-Position (BudgetLines) für ein akademisches Jahr:
 * die finalisierte Jahresplanung (BudgetLinePlan, alle Zeilen Status = final) → deren Planwerte
 * (fehlende Position = 0); sonst null = noch nicht finalisiert („planning"-Modus, nur Ausgaben).
 * (Bis 18.10.2026 gab es noch den Rückfall auf BudgetSubCategory.approved_budget im Anker-Jahr
 * AppConfig budget_year — das alte Budget ist entfernt.)
 * @param {number} year akademisches Startjahr (2026 = 2026/27)
 * @param {Array} subCategories Positionen ({id, …})
 * @param {Array} planRows BudgetLinePlan-Zeilen ({Year, SubCategoryID, PlannedAmount, Status})
 * @returns {Map<string, number>|null}
 */
export function approvedMapForYear(year, subCategories, planRows) {
    const rows = (planRows || []).map(r => r.fields || r).filter(r => Number(r.Year) === Number(year));
    const isFinal = rows.length > 0 && rows.every(r => String(r.Status || '').toLowerCase() === 'final');
    if (!isFinal) return null;
    const map = new Map((subCategories || []).map(s => [String(s.id), 0]));
    for (const r of rows) map.set(String(r.SubCategoryID), Number(r.PlannedAmount) || 0);
    return map;
}

// ============================================================
// BUCHUNGSDATUM (laufende Saison)
// ============================================================

/**
 * Wird eine Ausgabe JETZT gebucht, zählt sie für die laufende Saison: liegt das Kauf-/Belegdatum
 * vor dem 1. Juli des aktuellen akademischen Jahres, bekommt die Budget-Zeile das heutige Datum.
 * Das echte Datum bleibt im PDF und in der Notiz.
 * @returns {{ date: string, moved: boolean, note: string }}
 */
export function bookingDate(purchaseISO) {
    const purchase = String(purchaseISO || '').slice(0, 10);
    const today = parishToday();
    const { since, label } = academicYear(today);
    if (purchase && purchase < since) {
        return { date: today, moved: true, note: `Purchased ${purchase}, booked to the ${label} season` };
    }
    return { date: purchase || today, moved: false, note: '' };
}

/** Geldbeträge auf Cent runden (Betrag ist in BudgetItems ein varchar). */
export function roundMoney(n) {
    return Math.round((Number(n) || 0) * 100) / 100;
}
