/**
 * /modules/Budget/BudgetPlanning.js
 * Jahresplanung: Budget fürs kommende akademische Jahr (Jul–Jun) planen — pro
 * Unterkategorie der Ist-Verbrauch und das Budget des Vorjahres als Orientierung,
 * daneben ein editierbares Plan-Feld. Rechts ein Kalkulator mit den geplanten
 * Diensten der Budgetperiode (Messen, Chor-Messen, Section-Leader-Kosten, Cantors).
 * Gespeichert in BudgetLinePlan (Year = akademisches Startjahr, SubCategoryID = BudgetLines.id,
 * PlannedAmount, Note) — mit Historie. Bis 18.10.2026 konnte das Modal auch ins alte Budget
 * (BudgetPlan + BudgetSubCategory.approved_budget + AppConfig budget_year) schreiben; das ist weg.
 */

import { $, $$, escapeHtml, formatMoney } from '/src/core/utils.js';
import { weekdayOrNone, weekdayName, formatDay, formatClock } from '/src/core/parish-time.js';
import { academicYear, academicYearStarting } from '/src/core/academic-year.js';
import { notify } from '/src/core/notifications.js';
import { logger } from '/src/core/logger.js';
import { modalManager } from '/src/components/modal-manager.js';
import { dataService } from '/src/core/data-service.js';
import { isSectionLeader } from '/src/core/user-roles.js';
import { FEE_DEFAULT_KEYS, effectiveFee, feeAmount } from '/src/core/payroll-rules.js';
import { configService } from '/src/core/config-service.js';
import { confirm } from '/src/core/confirmDialog.js';
import { authService } from '/src/core/auth-service.js';
import { apiJson, insertedId, approvedMapForYear, roundMoney } from './budget-shared.js';

let categories = [], subCategories = [], items = [];
let planRows = [];      // alle BudgetLinePlan-Zeilen (roh, frisch vom Server) — Quelle für approvedMapForYear
let plansByYear = {};   // year → { subId → {id, amount, note, status} }
let statusByYear = {};  // year → 'draft' | 'final'
let planYear = null;    // akademisches Startjahr (2026 = 2026/27)
let busy = false;       // Doppelklick-Schutz für Save/Finalize/Reopen

// Einklapp-Status der Calculator-Karten (überlebt Re-Renders)
let calcCollapsed = { services: false, orchestra: false };
// Orchester-Kalkulator-Eingaben (überleben Re-Renders)
let orchState = { instruments: '', gage: '', provisionOn: true, provisionPct: 20 };

function acadLabel(y) { return `${y}/${(y + 1) % 100}`; }

/** BudgetLinePlan-Schreibzugriffe erlaubt der Server nur Admins. */
function canEditPlan() {
    return authService.isAdmin?.() === true;
}

const PLAN_TABLE = 'BudgetLinePlan';

export function initBudgetPlanning(cats, subs, budgetItems) {
    categories = cats || []; subCategories = subs || []; items = budgetItems || [];
}
export function updateBudgetPlanningData(cats, subs, budgetItems) {
    categories = cats || []; subCategories = subs || []; items = budgetItems || [];
}
// Beim Tab-Wechsel: gecachte Plan-Daten freigeben (werden beim nächsten Öffnen neu geladen).
export function cleanupBudgetPlanning() {
    plansByYear = {};
    statusByYear = {};
    planRows = [];
    closeCalcPopup();
}

/** Kalkulator-Popup (hängt am body) schließen und entfernen. */
function closeCalcPopup() {
    const pop = document.getElementById('bpCalcPopup');
    if (!pop) return;
    try { modalManager.close(pop); } catch { /* schon zu */ }
    pop.remove();
}

/**
 * Alle BudgetLinePlan-Zeilen frisch vom Server (flach: {id, Year, SubCategoryID, PlannedAmount, Note, Status}).
 * Auch für Budget.js: approvedMapForYear(year, subCategories, await loadPlanRows()).
 */
export async function loadPlanRows() {
    const data = await apiJson(`/api/db-proxy.php?table=${PLAN_TABLE}`);
    const rows = Array.isArray(data) ? data : (data.data || []);
    return rows.map(raw => ({ ...(raw.fields || raw), id: raw.id ?? (raw.fields || {}).id }));
}

export async function openBudgetPlanningModal() {
    const cur = academicYear().startYear;
    const sel = $('#bpPlanYear');
    sel.innerHTML = [cur, cur + 1, cur + 2]
        .map(y => `<option value="${y}"${y === cur + 1 ? ' selected' : ''}>${acadLabel(y)} (Jul–Jun)</option>`)
        .join('');
    planYear = cur + 1;
    sel.onchange = () => { planYear = parseInt(sel.value); render(); };
    $('#bpPrefill').onclick = prefillFromActuals;
    $('#bpSave').onclick = savePlan;
    const fin = $('#bpFinalize'); if (fin) fin.onclick = finalizePlan;
    const rop = $('#bpReopen'); if (rop) rop.onclick = reopenPlan;
    $$('#budgetPlanningModal .bp-close').forEach(b => b.onclick = () => modalManager.close('budgetPlanningModal'));
    // Bei jedem Öffnen frisch laden — ein anderer Admin kann inzwischen geplant/finalisiert haben
    await loadPlans();
    render();
    // Schließt das Planungs-Modal (✕, ESC, Close), geht auch ein offenes Kalkulator-Popup mit zu
    modalManager.open('budgetPlanningModal', { onClose: closeCalcPopup });
}

async function loadPlans() {
    try {
        planRows = await loadPlanRows();
    } catch (e) {
        logger.warn('[BudgetPlanning] load', e);
        notify.error('Could not load the budget plans: ' + e.message);
        planRows = [];
    }
    plansByYear = {};
    statusByYear = {};
    for (const r of planRows) {
        const y = parseInt(r.Year);
        const status = String(r.Status || '').toLowerCase() === 'final' ? 'final' : 'draft';
        (plansByYear[y] = plansByYear[y] || {})[String(r.SubCategoryID)] = {
            id: r.id, amount: r.PlannedAmount, note: r.Note || '', status
        };
    }
    // Ein Jahr gilt nur als final, wenn ALLE seine Zeilen final sind (wie approvedMapForYear)
    for (const [y, plans] of Object.entries(plansByYear)) {
        const list = Object.values(plans);
        statusByYear[y] = list.length && list.every(p => p.status === 'final') ? 'final' : 'draft';
    }
}

/** Netto-Verbrauch pro Unterkategorie im akademischen Jahr (1. Juli – 30. Juni).
 *  Einnahmen (Betrag < 0, z.B. Music Collections / Spenden) zählen als Minus mit. */
function spentBySubInAcadYear(startYear) {
    const map = {};
    const { since: from, until: to } = academicYearStarting(startYear);
    for (const it of items) {
        const d = String(it.Datum || it.date || '').slice(0, 10);
        if (d < from || d > to) continue;
        const amt = parseFloat(it.Betrag || it.amount || 0) || 0;
        if (!amt) continue;
        const sub = String(it.BudgetSubCategoryID || '');
        map[sub] = (map[sub] || 0) + amt;
    }
    return map;
}

/** Einzel-Buchungen einer Unterkategorie im akademischen Jahr (für aufgeklappte Detailzeilen). */
function itemsForSubInAcadYear(sid, startYear) {
    const { since: from, until: to } = academicYearStarting(startYear);
    return items
        .filter(it => String(it.BudgetSubCategoryID || '') === String(sid))
        .filter(it => {
            const d = String(it.Datum || it.date || '').slice(0, 10);
            return d >= from && d <= to;
        })
        .sort((a, b) => String(a.Datum || '').localeCompare(String(b.Datum || '')));
}

/** Distinct-Einträge (nach Beschreibung) einer Unterkategorie + Ist-Summe je Eintrag. */
function distinctEntriesForSub(sid, startYear) {
    const map = new Map();
    for (const it of itemsForSubInAcadYear(sid, startYear)) {
        const desc = String(it.Beschreibung || it.description || 'Buchung').trim();
        const amt = parseFloat(it.Betrag || it.amount || 0) || 0;
        map.set(desc, (map.get(desc) || 0) + amt);
    }
    return [...map.entries()].map(([desc, actual]) => ({ desc, actual }));
}

/** Plan-Aufteilung je Eintrag aus dem Note-Feld (JSON) lesen. */
function parseBreakdown(note) {
    if (!note) return null;
    try { const o = JSON.parse(note); return o && o.entries ? o.entries : null; }
    catch { return null; }
}

// ---- Currency input helpers (display "$1,200.00", parse back to number) ----
const stripMoney = v => String(v ?? '').replace(/[^0-9.\-]/g, '');
const moneyNum = el => parseFloat(stripMoney(el.value)) || 0;
function fmtMoneyStr(raw) {
    const s = stripMoney(raw);
    if (s === '' || s === '-' || s === '.') return '';
    const n = parseFloat(s);
    if (isNaN(n)) return '';
    return n.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}
/** Markup für ein Währungs-Eingabefeld ($-Prefix + kompakter Input). */
function moneyField(cls, attrs, value) {
    const v = (value === '' || value == null) ? '' : value;
    return `<span class="bp-money"><span class="bp-money-sym">$</span><input type="text" inputmode="decimal" class="field-input ${cls}" ${attrs} value="${escapeHtml(String(v))}" placeholder="—"></span>`;
}
/** Bindet Focus/Blur/Input-Formatierung an ein Geld-Eingabefeld. */
function bindMoneyInput(inp) {
    inp.onfocus = () => { inp.value = stripMoney(inp.value); };
    inp.onblur = () => { inp.value = fmtMoneyStr(inp.value); recalcTotal(); };
    inp.oninput = recalcTotal;
    inp.value = fmtMoneyStr(inp.value);
}

// ============================================================
// KALKULATOR — geplante Dienste der Budgetperiode
// ============================================================

const toBool = (v) => v === true || v === 'true' || v === 1 || v === '1';

/** Regulärer Messplan: Sa 17:00, So 07:30, So 09:30. */
function isRegularMass(d) {
    const day = String(d.Datum || '').slice(0, 10);
    const t = String(d.Uhrzeit || '').slice(0, 5);
    const dow = weekdayOrNone(day);   // 0 = Sunday, 6 = Saturday
    return (dow === 6 && t === '17:00') || (dow === 0 && (t === '07:30' || t === '09:30'));
}

/**
 * Kennzahlen für die Budgetperiode aus den bereits geplanten Diensten.
 * Budgetjahr = Jul–Jun. „Messen gesamt" = Dienste vom Typ „Service" (ServiceTypesID 1) —
 * das ist der reguläre Messtyp. (Die `Category`-Spalte in ServiceTypes steuert nur die
 * Modal-Zuordnung, NICHT die Messen-Statistik!). Proben = Auswahl 5.
 */
const MASS_TYPE_ID = 1;   // ServiceTypes id 1 = „Service" (reguläre Messe)

function computePlanningStats(startYear) {
    const { since: from, until: to } = academicYearStarting(startYear);
    const dienste = (dataService.get('Dienste') || []).filter(d => {
        const day = String(d.Datum || '').slice(0, 10);
        return day >= from && day <= to;
    });
    const masses = dienste.filter(d => Number(d.Auswahl) === MASS_TYPE_ID);
    const extraMasses = masses.filter(m => !isRegularMass(m));
    // „Messe mit Chor" = Messe mit IRGENDEINEM Chor in der ServiceChoirs-Junction (egal welcher).
    // Dazu pro Dienst die zugeordneten Chor-NAMEN (für die Popup-Anzeige). `WithChoir`-Flag = veraltet, ungenutzt.
    const choirNameById = new Map((dataService.get('Choirs') || []).map(c => { const r = c.fields || c; return [String(r.id), String(r.Name || '')]; }));
    const choirNamesByDienst = {};
    (dataService.get('ServiceChoirs') || []).forEach(sc => {
        const r = sc.fields || sc;
        const did = String(r.DiensteID ?? r.Dienste ?? '');
        const cn = choirNameById.get(String(r.ChoirID ?? ''));
        if (did && cn) (choirNamesByDienst[did] = choirNamesByDienst[did] || []).push(cn);
    });
    const dienstId = m => String(m.id ?? m.DiensteID ?? m.Id ?? '');
    const choirMasses = masses.filter(m => !!choirNamesByDienst[dienstId(m)]);

    // Proben aufgeschlüsselt: Section Leader = eigener Typ (Auswahl 6); Schola = Choir Rehearsal (5)
    // mit zugeordnetem Schola-Chor; Church Choir = übrige Choir Rehearsals (5).
    const hasSchola = m => (choirNamesByDienst[dienstId(m)] || []).some(n => /schola/i.test(n));
    const choirReh = dienste.filter(d => Number(d.Auswahl) === 5);
    const slReh = dienste.filter(d => Number(d.Auswahl) === 6);
    const scholaRehearsals = choirReh.filter(hasSchola);
    const churchChoirRehearsals = choirReh.filter(m => !hasSchola(m));
    const sectionLeaderRehearsals = slReh;
    const rehearsals = [...churchChoirRehearsals, ...sectionLeaderRehearsals, ...scholaRehearsals];
    // Sonntage, an denen der Chor singt (SLs ohnehin da + vergütet) — distinct Tage
    const choirSundays = new Set(
        choirMasses
            .filter(m => weekdayOrNone(String(m.Datum || '').slice(0, 10)) === 0)
            .map(m => String(m.Datum || '').slice(0, 10))
    ).size;

    // Gebühren: nur AKTIVE, bezahlte Section Leaders (wie Budget.js sectionLeaderCount);
    // Standard-Fee = Settings → General → Payroll, sonst häufigster Wert — nur Rückfall,
    // gerechnet wird mit dem Satz jedes Leaders (persönlich oder Standard, payroll-rules.js)
    const cfg = (key) => configService.get(key, '');
    const users = dataService.get('Benutzer') || [];
    const isActive = u => { const a = u.Aktiv; return a === undefined || a === null || a === '' || (a != 0 && a !== '0' && a !== false); };
    const sls = users.filter(u => isSectionLeader(u) && isActive(u) && effectiveFee(u, 'sectionLeader', 'service', cfg) > 0);
    const mode = (arr) => {
        const c = {};
        arr.forEach(v => c[v] = (c[v] || 0) + 1);
        return Number(Object.entries(c).sort((a, b) => b[1] - a[1])[0]?.[0] || 0);
    };
    const FALLBACK_FEE_SERVICE = 70, FALLBACK_FEE_REHEARSAL = 30;   // nur wenn kein Leader einen Satz hat
    const feeService = feeAmount(cfg(FEE_DEFAULT_KEYS.sectionLeader.service))
        || mode(sls.map(u => effectiveFee(u, 'sectionLeader', 'service', cfg))) || FALLBACK_FEE_SERVICE;
    const feeRehearsal = feeAmount(cfg(FEE_DEFAULT_KEYS.sectionLeader.rehearsal))
        || mode(sls.map(u => effectiveFee(u, 'sectionLeader', 'rehearsal', cfg)).filter(n => n > 0)) || FALLBACK_FEE_REHEARSAL;
    // Kantoren: Standard aus Settings, sonst wie bisher der Section-Leader-Satz.
    // Organisten: Standard aus Settings, sonst 0 (Staff-Organisten werden nicht bezahlt).
    const cantorFee = feeAmount(cfg(FEE_DEFAULT_KEYS.cantor.service)) ?? feeService;
    const organistFee = feeAmount(cfg(FEE_DEFAULT_KEYS.organist.service)) ?? 0;

    // ── Individuelle Section-Leader-Kosten ───────────────────────────────────────
    // Pro Dienst werden die EINZELNEN Section Leader erfasst, die Mitglied EINER der dem Dienst
    // zugeordneten Chorgruppen sind (ChoirMembers). Doppelzahlung ausgeschlossen: pro Dienst zählt
    // jeder SL nur EINMAL (distinct über alle zugeordneten Gruppen). Schola ohne SL-Member → 0.
    const slId = u => String(u.id ?? u.BenutzerID ?? '');
    const slIdSet = new Set(sls.map(slId));
    const slFee = new Map(sls.map(u => [slId(u), effectiveFee(u, 'sectionLeader', 'service', cfg) || feeService]));
    const slFeeReh = new Map(sls.map(u => [slId(u), effectiveFee(u, 'sectionLeader', 'rehearsal', cfg) || feeRehearsal]));
    const slName = new Map(sls.map(u => [slId(u), `${u.Vorname || ''} ${u.Nachname || ''}`.trim()]));

    const choirSlMembers = {};   // ChoirID → Set<SL-id>
    (dataService.get('ChoirMembers') || []).forEach(cm => {
        const r = cm.fields || cm;
        if (!(r.Active === true || r.Active === 1 || r.Active === '1')) return;
        const uid = String(r.BenutzerID ?? '');
        if (!slIdSet.has(uid)) return;
        const cid = String(r.ChoirID ?? '');
        if (cid) (choirSlMembers[cid] = choirSlMembers[cid] || new Set()).add(uid);
    });
    const choirIdsByDienst = {};   // DiensteID → Set<ChoirID>
    (dataService.get('ServiceChoirs') || []).forEach(sc => {
        const r = sc.fields || sc;
        const did = String(r.DiensteID ?? '');
        const cid = String(r.ChoirID ?? '');
        if (did && cid) (choirIdsByDienst[did] = choirIdsByDienst[did] || new Set()).add(cid);
    });
    // distinct Section Leader, die an einem Dienst über ihre Gruppe(n) „abgerufen" werden
    const slsCalledAt = (m) => {
        const out = new Set();
        (choirIdsByDienst[dienstId(m)] || new Set()).forEach(cid =>
            (choirSlMembers[cid] || new Set()).forEach(uid => out.add(uid)));
        return out;
    };
    const slNamesByDienst = {};   // DiensteID → [SL-Namen] (für Popup)
    let slMassPayments = 0, slMassCost = 0;
    const slMassEinsaetze = [];
    masses.forEach(m => {
        const called = slsCalledAt(m);
        if (!called.size) return;
        slMassPayments += called.size;
        called.forEach(uid => slMassCost += (slFee.get(uid) || feeService));
        slNamesByDienst[dienstId(m)] = [...called].map(uid => slName.get(uid) || uid);
        slMassEinsaetze.push(m);
    });
    // SL-Proben-Einsätze: jede Probe, in der eine Gruppe probt, der ein SL angehört
    // (Church-Choir-Probe ruft die SLs aus Church Choir, SL-Probe die der SL-Gruppe usw.; Schola = keine SLs)
    let slRehPayments = 0, slRehCost = 0;
    const slRehEinsaetze = [];
    rehearsals.forEach(m => {
        const called = slsCalledAt(m);
        if (!called.size) return;
        slRehPayments += called.size;
        called.forEach(uid => slRehCost += (slFeeReh.get(uid) || feeRehearsal));
        slNamesByDienst[dienstId(m)] = [...called].map(uid => slName.get(uid) || uid);
        slRehEinsaetze.push(m);
    });
    const slTotalCost = slMassCost + slRehCost;

    return {
        massesTotal: masses.length,
        regularMasses: masses.length - extraMasses.length,
        extraMasses: extraMasses.length,
        choirMasses: choirMasses.length,
        choirSundays,
        rehearsals: rehearsals.length,
        churchChoirRehearsals: churchChoirRehearsals.length,
        sectionLeaderRehearsals: sectionLeaderRehearsals.length,
        scholaRehearsals: scholaRehearsals.length,
        feeService,
        feeRehearsal,
        slCount: sls.length,
        // Individuelle Section-Leader-Kosten (Mitgliedschaft → Einsatz je Dienst, distinct, keine Doppelzahlung)
        slMassEinsaetze: slMassEinsaetze.length,   // Messen mit ≥1 SL-Einsatz
        slMassPayments,                            // Summe SL-Einsätze über alle Messen
        slMassCost,
        slRehPayments,
        slRehEinsaetze: slRehEinsaetze.length,      // Proben mit ≥1 SL-Einsatz
        slRehCost,
        slTotalCost,
        // Cantors: zunächst für jede Messe ein Kantor × Fee
        cantorFee,
        cantorsTotal: masses.length * cantorFee,
        // Gutschrift: an Messen mit anwesendem (bereits bezahltem) Section Leader entfällt der Kantor
        cantorCreditMasses: slMassEinsaetze.length,
        alreadyPaidCredit: -(slMassEinsaetze.length * cantorFee),
        // Netto-Kantoren nach Gutschrift
        cantorsNet: (masses.length - slMassEinsaetze.length) * cantorFee,
        // Organisten: Obergrenze — jede Messe × Standard-Honorar (Staff-Organisten ggf. von Hand abziehen)
        organistFee,
        organistsTotal: masses.length * organistFee,
        // Chor-Namen + SL-Namen je Dienst-id (für die Popup-Listen).
        choirNamesByDienst,
        slNamesByDienst,
        // Dienst-Listen für die klickbaren Zähler im Kalkulator
        lists: {
            massesTotal:   { title: 'Total Masses', services: masses },
            regularMasses: { title: 'Regular Masses (Sat 5pm, Sun 7:30 / 9:30)', services: masses.filter(isRegularMass) },
            extraMasses:   { title: 'Additional Masses', services: extraMasses },
            choirMasses:   { title: 'Masses with Choir', services: choirMasses },
            churchChoirRehearsals:   { title: 'Church Choir Rehearsals', services: churchChoirRehearsals },
            sectionLeaderRehearsals: { title: 'Section Leader Rehearsals', services: sectionLeaderRehearsals },
            scholaRehearsals:        { title: 'Schola Rehearsals', services: scholaRehearsals },
            slMassEinsaetze: { title: `Section Leader Assignments · Masses (${slMassPayments} assignments across ${slMassEinsaetze.length} masses)`, services: slMassEinsaetze, showSl: true },
            slRehEinsaetze: { title: `Section Leader Assignments · Rehearsals (${slRehPayments} assignments across ${slRehEinsaetze.length} rehearsals)`, services: slRehEinsaetze, showSl: true },
        },
    };
}

function renderCalc(stats) {
    const el = $('#bpCalc');
    if (!el) return;
    const f = formatMoney;
    const count = (key, n) => `<button type="button" class="bp-calc-count" data-list="${key}" title="Show list">${n}</button>`;
    const chev = c => `<span class="bp-calc-chevron">${c ? '▸' : '▾'}</span>`;
    el.innerHTML = `
      <div class="bp-calc-card${calcCollapsed.services ? ' is-collapsed' : ''}" data-card="services">
        <button type="button" class="bp-calc-cardhd" data-toggle="services">${chev(calcCollapsed.services)}<h3>Calculator ${acadLabel(planYear)}</h3></button>
        <div class="bp-calc-cardbody">
        <div class="bp-calc-section">
            <div class="bp-calc-row bp-calc-done"><span>Total Masses</span>${count('massesTotal', stats.massesTotal)}</div>
            <div class="bp-calc-row bp-calc-sub"><span>regular (Sat 5pm, Sun 7:30 / 9:30)</span>${count('regularMasses', stats.regularMasses)}</div>
            <div class="bp-calc-row bp-calc-sub"><span>additional masses</span>${count('extraMasses', stats.extraMasses)}</div>
            <div class="bp-calc-row"><span>Masses with Choir</span>${count('choirMasses', stats.choirMasses)}</div>
            <div class="bp-calc-row"><span>Church Choir Rehearsals</span>${count('churchChoirRehearsals', stats.churchChoirRehearsals)}</div>
            <div class="bp-calc-row"><span>Section Leader Rehearsals</span>${count('sectionLeaderRehearsals', stats.sectionLeaderRehearsals)}</div>
            <div class="bp-calc-row"><span>Schola Rehearsals</span>${count('scholaRehearsals', stats.scholaRehearsals)}</div>
        </div>
        <div class="bp-calc-section">
            <div class="bp-calc-title">Section Leaders (individual — no double payment)</div>
            <div class="bp-calc-row bp-calc-sub"><span>Mass assignments ${count('slMassEinsaetze', stats.slMassPayments)} (across ${stats.slMassEinsaetze} masses)</span><strong>${f(stats.slMassCost)}</strong></div>
            <div class="bp-calc-row bp-calc-sub"><span>Rehearsal assignments ${count('slRehEinsaetze', stats.slRehPayments)} (across ${stats.slRehEinsaetze} rehearsals)</span><strong>${f(stats.slRehCost)}</strong></div>
            <div class="bp-calc-row bp-calc-total"><span>Section Leaders total</span><strong>${f(stats.slTotalCost)}</strong></div>
        </div>
        <div class="bp-calc-section">
            <div class="bp-calc-title">Cantors</div>
            <div class="bp-calc-row bp-calc-sub bp-calc-done"><span>${stats.massesTotal} masses × ${f(stats.cantorFee)}</span><strong>${f(stats.cantorsTotal)}</strong></div>
            <div class="bp-calc-row bp-calc-sub"><span>Cantor credit: ${count('slMassEinsaetze', stats.cantorCreditMasses)} masses with Section Leader × ${f(stats.cantorFee)}</span><strong>${f(stats.alreadyPaidCredit)}</strong></div>
            <div class="bp-calc-row bp-calc-total"><span>Cantors net (${stats.massesTotal} − ${stats.cantorCreditMasses} masses)</span><strong>${f(stats.cantorsNet)}</strong></div>
        </div>
        <div class="bp-calc-section">
            <div class="bp-calc-title">Organists</div>
            <div class="bp-calc-row bp-calc-total"><span>${stats.massesTotal} masses × ${f(stats.organistFee)}${stats.organistFee ? '' : ' (no default fee set)'}</span><strong>${f(stats.organistsTotal)}</strong></div>
            <p class="bp-calc-hint">Upper bound: staff organists are not paid per mass. Weddings, funerals and rehearsals are not included.</p>
        </div>
        <button type="button" class="btn btn-secondary bp-calc-apply" id="bpApplyCalc"${canEditPlan() && statusByYear[planYear] !== 'final' ? '' : ' hidden'}>Apply calculator suggestions</button>
        <p class="bp-calc-hint">Based on already-scheduled services ${acadLabel(planYear)}. Applies suggestions for Section Leader, Cantors, Organists and credit rows. Click a counter for the service list.</p>
        </div>
      </div>
      ${renderOrchestraCard()}
    `;
    $('#bpApplyCalc').onclick = () => applyCalcSuggestions(stats);
    el.querySelectorAll('.bp-calc-count').forEach(btn =>
        btn.onclick = () => renderCalcList(stats, btn.dataset.list)
    );
    el.querySelectorAll('.bp-calc-cardhd').forEach(btn => {
        btn.onclick = () => {
            const k = btn.dataset.toggle;
            calcCollapsed[k] = !calcCollapsed[k];
            btn.closest('.bp-calc-card').classList.toggle('is-collapsed', calcCollapsed[k]);
            const chevEl = btn.querySelector('.bp-calc-chevron');
            if (chevEl) chevEl.textContent = calcCollapsed[k] ? '▸' : '▾';
        };
    });
    bindOrchestra();
}

/** Orchester-Kalkulator: Instrumente × Gage + optionale Provision (Standard 20% on top). */
function renderOrchestraCard() {
    const o = orchState;
    return `
      <div class="bp-calc-card bp-orch-card${calcCollapsed.orchestra ? ' is-collapsed' : ''}${o.provisionOn ? '' : ' bp-prov-off'}" data-card="orchestra">
        <button type="button" class="bp-calc-cardhd" data-toggle="orchestra"><span class="bp-calc-chevron">${calcCollapsed.orchestra ? '▸' : '▾'}</span><h3>Orchestra Calculator</h3></button>
        <div class="bp-calc-cardbody">
          <div class="bp-orch-field">
            <label>Number of instruments</label>
            <input type="number" min="0" step="1" class="field-input bp-orch-instr" value="${escapeHtml(String(o.instruments))}" placeholder="0">
          </div>
          <div class="bp-orch-field">
            <label>Fee per instrument</label>
            ${moneyField('bp-orch-gage', '', o.gage === '' ? '' : o.gage)}
          </div>
          <label class="bp-orch-prov">
            <input type="checkbox" class="bp-orch-prov-on"${o.provisionOn ? ' checked' : ''}>
            <span>Provision</span>
            <input type="number" min="0" step="1" class="field-input bp-orch-prov-pct" value="${escapeHtml(String(o.provisionPct))}">
            <span>% on top</span>
          </label>
          <div class="bp-calc-section bp-orch-result">
            <div class="bp-calc-row"><span class="bp-orch-base-lbl">Musicians</span><strong class="bp-orch-base">—</strong></div>
            <div class="bp-calc-row bp-calc-sub bp-orch-prov-row"><span class="bp-orch-prov-lbl">Provision</span><strong class="bp-orch-prov-amt">—</strong></div>
            <div class="bp-calc-row bp-calc-total"><span>Total</span><strong class="bp-orch-total">—</strong></div>
          </div>
        </div>
      </div>`;
}

function computeOrch() {
    const o = orchState;
    const n = Math.max(0, parseInt(o.instruments) || 0);
    const g = parseFloat(stripMoney(String(o.gage))) || 0;
    const base = n * g;
    const pct = o.provisionOn ? (parseFloat(o.provisionPct) || 0) : 0;
    const prov = base * pct / 100;
    return { n, g, base, pct, prov, total: base + prov };
}

function renderOrchResult(card) {
    const r = computeOrch();
    card.querySelector('.bp-orch-base-lbl').textContent = `${r.n} × ${formatMoney(r.g)}`;
    card.querySelector('.bp-orch-base').textContent = formatMoney(r.base);
    card.querySelector('.bp-orch-prov-lbl').textContent = `Provision (${r.pct}%)`;
    card.querySelector('.bp-orch-prov-amt').textContent = formatMoney(r.prov);
    card.querySelector('.bp-orch-total').textContent = formatMoney(r.total);
}

function bindOrchestra() {
    const card = $('#bpCalc')?.querySelector('.bp-orch-card');
    if (!card) return;
    const instr = card.querySelector('.bp-orch-instr');
    const gage = card.querySelector('.bp-orch-gage');
    const provOn = card.querySelector('.bp-orch-prov-on');
    const provPct = card.querySelector('.bp-orch-prov-pct');
    const upd = () => {
        orchState.instruments = instr.value;
        orchState.gage = stripMoney(gage.value);
        orchState.provisionOn = provOn.checked;
        orchState.provisionPct = provPct.value;
        renderOrchResult(card);
    };
    instr.oninput = upd;
    gage.oninput = upd;
    gage.onfocus = () => { gage.value = stripMoney(gage.value); };
    gage.onblur = () => { gage.value = fmtMoneyStr(gage.value); orchState.gage = stripMoney(gage.value); };
    provOn.onchange = () => { card.classList.toggle('bp-prov-off', !provOn.checked); upd(); };
    provPct.oninput = upd;
    if (gage.value) gage.value = fmtMoneyStr(gage.value);
    renderOrchResult(card);
}

/** Liste der Dienste hinter einem Kalkulator-Zähler als POPUP (Overlay), mit Chorgruppe je Zeile. */
function renderCalcList(stats, key) {
    const list = stats.lists?.[key];
    if (!list) return;
    const cmap = stats.choirNamesByDienst || {};
    const slmap = stats.slNamesByDienst || {};
    const dId = s => String(s.id ?? s.DiensteID ?? s.Id ?? '');
    const rows = [...list.services]
        .sort((a, b) => `${a.Datum}${a.Uhrzeit || ''}`.localeCompare(`${b.Datum}${b.Uhrzeit || ''}`))
        .map(s => {
            const day = String(s.Datum || '').slice(0, 10);
            const choirs = (cmap[dId(s)] || []).join(', ');
            const slNames = list.showSl ? (slmap[dId(s)] || []) : [];
            return `<div class="bp-calc-list-row">
                <span class="bp-calc-list-date">${weekdayName(day)}, ${formatDay(day, 'medium')}</span>
                <span class="bp-calc-list-time">${formatClock(String(s.Uhrzeit || '').slice(0, 5))}</span>
                <span class="bp-calc-list-feast">${escapeHtml(s.Feast || '')}</span>
                ${choirs ? `<span class="bp-calc-list-choir">Choir: ${escapeHtml(choirs)}</span>` : ''}
                ${slNames.length ? `<span class="bp-calc-list-sl">Section Leaders (${slNames.length}): ${escapeHtml(slNames.join(', '))}</span>` : ''}
            </div>`;
        }).join('');

    // Über den modalManager öffnen → liegt im Modal-Stack: Esc / Backdrop-Klick schließen NUR
    // dieses Popup (oben), nicht das darunterliegende Planungs-Modal.
    closeCalcPopup();
    const el = document.createElement('div');
    el.id = 'bpCalcPopup';
    el.className = 'bp-calc-popup-modal';
    el.innerHTML = `
        <div class="bp-calc-popup" role="dialog" aria-modal="true">
            <div class="bp-calc-popup-hd">
                <h3>${escapeHtml(list.title)} (${list.services.length})</h3>
                <button type="button" class="bp-calc-popup-close" id="bpCalcPopupClose" aria-label="Close">&times;</button>
            </div>
            <div class="bp-calc-list">${rows || '<div class="bp-calc-hint">No services.</div>'}</div>
        </div>`;
    document.body.appendChild(el);
    modalManager.open(el, { closeOnBackdrop: true, closeOnEsc: true, onClose: () => el.remove() });
    el.querySelector('#bpCalcPopupClose').onclick = () => modalManager.close(el);
}

/** Kalkulator-Werte in die passenden Plan-Felder schreiben. */
function applyCalcSuggestions(stats) {
    let applied = 0;
    document.querySelectorAll('#bpBody tr[data-sub]').forEach(tr => {
        const name = (tr.querySelector('.bp-sub')?.textContent || '').trim();
        const inp = tr.querySelector('.bp-plan');
        if (!inp) return;
        let value = null;
        if (/credit|gutschrift|already paid/i.test(name)) value = stats.alreadyPaidCredit;
        // Combined "Section Leaders" subcategory → individually computed total cost.
        else if (/^section leaders\b/i.test(name)) value = stats.slTotalCost;
        else if (/^cantors\b/i.test(name)) value = stats.cantorsTotal;
        else if (/^organists\b/i.test(name)) value = stats.organistsTotal;
        if (value !== null) { inp.value = fmtMoneyStr(value); applied++; }
    });
    recalcTotal();
    notify.success(`${applied} suggestions applied.`);
}

// ============================================================
// RENDER
// ============================================================

function render() {
    const prevYear = planYear - 1;
    // Genehmigtes Budget des Vorjahres: die finalisierte Planung jenes Jahres
    const prevApproved = approvedMapForYear(prevYear, subCategories, planRows);
    $('#bpColPrevApproved').textContent = `Approved ${acadLabel(prevYear)}`;
    $('#bpColPrevSpent').textContent = `Actual ${acadLabel(prevYear)}`;
    $('#bpColPlan').textContent = `Plan ${acadLabel(planYear)}`;
    const approvedCell = (n) => prevApproved ? formatMoney(n) : '–';
    const spent = spentBySubInAcadYear(prevYear);
    const plans = plansByYear[planYear] || {};
    const body = $('#bpBody');
    let totalPlan = 0, totalSpent = 0, totalApproved = 0;

    // Unterkategorien, die als eingerückte Sub-Posten unter ihrer Hauptzeile (Cantors) erscheinen
    const isChildSub = name => /gutschrift|services by volunteers|by volunteers/i.test(name || '');
    // Kategorien, deren Einzelbuchungen direkt eingeblendet werden (z.B. Collections-Einnahmen)
    const expandItems = name => /collection/i.test(name || '');
    const visibleCats = categories.filter(c => !c.exclude_from_budget);
    const rows = [];
    for (const cat of visibleCats) {
        const subs = subCategories
            .filter(s => String(s.main_category_id) === String(cat.id))
            // Nach `sequence` aufsteigend (entspricht der „1., 2., 3."-Nummerierung); bei Gleichstand
            // numerisch-bewusst nach Name ("2" vor "10"), damit die Liste nicht durcheinander steht.
            .sort((a, b) =>
                (Number(a.sequence ?? 0) - Number(b.sequence ?? 0)) ||
                String(a.name || '').localeCompare(String(b.name || ''), undefined, { numeric: true }));
        if (!subs.length) continue;
        const cid = String(cat.id);
        rows.push(`<tr class="bp-cat-row"><td colspan="5">${escapeHtml(cat.name || 'Unnamed')}</td></tr>`);
        let catApproved = 0, catSpent = 0, catPlan = 0;
        for (const s of subs) {
            const sid = String(s.id);
            const approved = prevApproved ? (prevApproved.get(sid) || 0) : 0;
            const sp = spent[sid] || 0;
            const note = plans[sid]?.note ?? '';

            // Collections: Plan wird je Einzel-Eintrag eingegeben, Summe steht read-only an der Unterkategorie
            if (expandItems(cat.name)) {
                const saved = parseBreakdown(note);
                const entries = distinctEntriesForSub(sid, prevYear);
                if (saved) for (const k of Object.keys(saved)) {
                    if (!entries.some(e => e.desc === k)) entries.push({ desc: k, actual: 0 });
                }
                let subPlanSum = 0;
                const entryRows = entries.map(en => {
                    const has = saved && Object.prototype.hasOwnProperty.call(saved, en.desc);
                    const val = has ? (parseFloat(saved[en.desc]) || 0) : en.actual;
                    subPlanSum += parseFloat(val || 0) || 0;
                    return `<tr class="bp-entry-row" data-sub="${sid}" data-cat="${cid}">
                        <td class="bp-item">↳ ${escapeHtml(en.desc)}</td>
                        <td></td>
                        <td class="num">${formatMoney(en.actual)}</td>
                        <td class="num">${moneyField('bp-entry', `data-sub="${sid}" data-cat="${cid}" data-entry="${escapeHtml(en.desc)}"`, val === '' || val == null ? '' : val)}</td>
                        <td></td>
                    </tr>`;
                }).join('');
                totalApproved += approved; totalSpent += sp; totalPlan += subPlanSum;
                catApproved += approved; catSpent += sp; catPlan += subPlanSum;
                rows.push(`<tr data-sub="${sid}" data-cat="${cid}" class="bp-collection-sub">
                    <td class="bp-sub">${escapeHtml(s.name || 'Unnamed')}</td>
                    <td class="num">${approvedCell(approved)}</td>
                    <td class="num bp-spent" data-spent="${sp}">${formatMoney(sp)}</td>
                    <td class="num bp-sub-plansum" data-sub="${sid}">${formatMoney(subPlanSum)}</td>
                    <td></td>
                </tr>`);
                rows.push(entryRows);
                continue;
            }

            const plan = plans[sid]?.amount ?? '';
            const planNum = parseFloat(plan || 0) || 0;
            totalApproved += approved; totalSpent += sp; totalPlan += planNum;
            catApproved += approved; catSpent += sp; catPlan += planNum;
            const child = isChildSub(s.name);
            rows.push(`<tr data-sub="${sid}" data-cat="${cid}"${child ? ' class="bp-sub-child-row"' : ''}>
                <td class="bp-sub${child ? ' bp-sub-child' : ''}">${child ? '↳ ' : ''}${escapeHtml(s.name || 'Unnamed')}</td>
                <td class="num">${approvedCell(approved)}</td>
                <td class="num bp-spent" data-spent="${sp}">${formatMoney(sp)}</td>
                <td class="num">${moneyField('bp-plan', `data-sub="${sid}" data-cat="${cid}"`, plan === '' ? '' : plan)}</td>
                <td><input type="text" class="field-input bp-note" data-sub="${sid}" value="${escapeHtml(note)}" placeholder="optional"></td>
            </tr>`);
        }
        // Block-Zwischensumme: Budget letztes Jahr · Ist-Verbrauch letztes Jahr · Plan Folgejahr
        rows.push(`<tr class="bp-subtotal-row" data-cat-subtotal="${cid}">
            <td>Σ ${escapeHtml(cat.name || '')}</td>
            <td class="num">${approvedCell(catApproved)}</td>
            <td class="num">${formatMoney(catSpent)}</td>
            <td class="num bp-cat-plan" data-cat="${cid}">${formatMoney(catPlan)}</td>
            <td></td>
        </tr>`);
    }
    body.innerHTML = rows.join('') || '<tr><td colspan="5" class="fr-empty">No categories.</td></tr>';
    $('#bpFoot').innerHTML = `<tr><td><strong>Total</strong></td><td class="num"><strong>${approvedCell(totalApproved)}</strong></td><td class="num"><strong>${formatMoney(totalSpent)}</strong></td><td class="num"><strong id="bpPlanTotal">${formatMoney(totalPlan)}</strong></td><td></td></tr>`;
    body.querySelectorAll('.bp-plan, .bp-entry').forEach(bindMoneyInput);
    $('#bpTotalLabel').textContent = `Planned ${acadLabel(planYear)}: ${formatMoney(totalPlan)}`;

    renderCalc(computePlanningStats(planYear));
    applyPlanStatusUI();
}

// Sperrt/entsperrt die Felder + schaltet Buttons je nach Entwurf/Final-Status des Jahres.
// Ohne Admin-Rechte (nur Budget-Permission) ist die Planung reine Ansicht — der Server lehnt
// BudgetLinePlan-Schreibzugriffe dann ohnehin ab.
function applyPlanStatusUI() {
    const isFinal = statusByYear[planYear] === 'final';
    const editable = canEditPlan();
    $('#bpBody')?.querySelectorAll('.bp-plan, .bp-note, .bp-entry').forEach(i => { i.disabled = isFinal || !editable; });
    const badge = $('#bpStatusBadge');
    if (badge) {
        badge.textContent = isFinal ? 'Finalized' : 'Draft';
        badge.className = 'bp-status-badge ' + (isFinal ? 'final' : 'draft');
    }
    const show = (sel, on) => { const el = $(sel); if (el) el.hidden = !on; };
    show('#bpPrefill', editable && !isFinal);
    show('#bpSave', editable && !isFinal);
    show('#bpFinalize', editable && !isFinal);
    show('#bpReopen', editable && isFinal);
    show('#bpReadOnlyHint', !editable);
}

function recalcTotal() {
    let t = 0;
    const byCat = {}, bySub = {};
    document.querySelectorAll('#bpBody .bp-plan, #bpBody .bp-entry').forEach(i => {
        const v = moneyNum(i);
        t += v;
        const c = i.dataset.cat; if (c) byCat[c] = (byCat[c] || 0) + v;
        if (i.classList.contains('bp-entry')) {
            const s = i.dataset.sub; if (s) bySub[s] = (bySub[s] || 0) + v;
        }
    });
    document.querySelectorAll('#bpBody .bp-sub-plansum').forEach(td => {
        td.textContent = formatMoney(bySub[td.dataset.sub] || 0);
    });
    document.querySelectorAll('#bpBody .bp-cat-plan').forEach(td => {
        td.textContent = formatMoney(byCat[td.dataset.cat] || 0);
    });
    const el = $('#bpPlanTotal'); if (el) el.textContent = formatMoney(t);
    $('#bpTotalLabel').textContent = `Planned ${acadLabel(planYear)}: ${formatMoney(t)}`;
}

function prefillFromActuals() {
    if (!canEditPlan() || statusByYear[planYear] === 'final') return;
    document.querySelectorAll('#bpBody tr[data-sub]').forEach(tr => {
        const sp = parseFloat(tr.querySelector('.bp-spent')?.dataset.spent || 0) || 0;
        const inp = tr.querySelector('.bp-plan');
        if (inp && !stripMoney(inp.value)) inp.value = fmtMoneyStr(Math.ceil(sp / 50) * 50);   // round up to 50
    });
    recalcTotal();
    notify.info('Prefilled suggestions from actuals (empty fields)');
}

// ============================================================
// SPEICHERN / FINALISIEREN
// ============================================================

/** Bulk-PUT über db-proxy (max. 500 je Request) — statt eines Requests pro Zeile (Rate-Limit). */
async function bulkPut(table, updates) {
    for (let i = 0; i < updates.length; i += 500) {
        await apiJson(`/api/db-proxy.php?table=${table}&bulk=1`, { method: 'PUT', body: { updates: updates.slice(i, i + 500) } });
    }
}

/** Werte der Tabelle auslesen: sid → { amount: number|null, note: string } (leer = null/''). */
function readRowsFromTable() {
    const out = new Map();
    for (const tr of document.querySelectorAll('#bpBody tr[data-sub]')) {
        const sid = tr.dataset.sub;
        let amount, note;
        if (tr.classList.contains('bp-collection-sub')) {
            // Plan = Summe der Einzel-Eintrag-Eingaben; Aufteilung als JSON ins Note-Feld
            const breakdown = {}; let sum = 0; let anyVal = false;
            document.querySelectorAll(`#bpBody .bp-entry[data-sub="${sid}"]`).forEach(i => {
                const raw = stripMoney(i.value);
                if (raw !== '' && raw !== '-') { anyVal = true; const n = roundMoney(parseFloat(raw) || 0); sum += n; breakdown[i.dataset.entry] = n; }
            });
            amount = anyVal ? roundMoney(sum) : null;
            note = anyVal ? JSON.stringify({ entries: breakdown }) : '';
        } else {
            const raw = stripMoney(tr.querySelector('.bp-plan')?.value);
            amount = (raw === '' || raw === '-') ? null : roundMoney(parseFloat(raw) || 0);
            note = (tr.querySelector('.bp-note')?.value || '').trim();
        }
        out.set(sid, { amount, note });
    }
    return out;
}

/**
 * Persistiert NUR geänderte Zeilen des Planjahres ins BudgetPlan (anlegen / ändern / löschen).
 * Vorher frisch laden: legt ein anderer Admin parallel eine Zeile an, wird sie aktualisiert statt
 * am UNIQUE(Year, SubCategoryID) zu scheitern. Liefert { changed, failed: [Namen] }.
 */
async function persistRows() {
    const wanted = readRowsFromTable();
    await loadPlans();
    const plans = plansByYear[planYear] || {};
    const subName = sid => subCategories.find(s => String(s.id) === String(sid))?.name || `#${sid}`;
    const failed = [];
    const puts = [];
    const putSid = new Map();   // Plan-ID → Subkategorie (für die Fehlermeldung)
    let changed = 0;

    for (const [sid, want] of wanted) {
        const existing = plans[sid];
        const isEmpty = want.amount === null && !want.note;
        const curAmount = existing ? (existing.amount === null || existing.amount === '' ? null : roundMoney(existing.amount)) : null;
        const curNote = existing?.note || '';
        try {
            if (existing?.id && isEmpty) {
                await apiJson(`/api/db-proxy.php?table=${PLAN_TABLE}&id=${existing.id}`, { method: 'DELETE' });
                changed++;
            } else if (existing?.id) {
                if (curAmount !== want.amount || curNote !== want.note) {
                    puts.push({ id: existing.id, fields: { PlannedAmount: want.amount, Note: want.note || null } });
                    putSid.set(existing.id, sid);
                }
            } else if (!isEmpty) {
                const res = await apiJson(`/api/db-proxy.php?table=${PLAN_TABLE}`, {
                    method: 'POST',
                    body: { fields: { Year: planYear, SubCategoryID: parseInt(sid), PlannedAmount: want.amount, Note: want.note || null, Status: 'draft' } }
                });
                if (!insertedId(res)) throw new Error('No id returned');
                changed++;
            }
        } catch (e) {
            logger.error('[BudgetPlanning] save row', sid, e);
            failed.push(subName(sid));
        }
    }
    if (puts.length) {
        try { await bulkPut(PLAN_TABLE, puts); changed += puts.length; }
        catch (e) { logger.error('[BudgetPlanning] bulk save', e); failed.push(...puts.map(u => subName(putSid.get(u.id)))); }
    }
    await loadPlans();
    return { changed, failed };
}

function failText(failed) {
    const list = [...new Set(failed)];
    return list.length > 4 ? `${list.slice(0, 4).join(', ')} and ${list.length - 4} more` : list.join(', ');
}

// Entwurf speichern: Werte sichern, Jahr bleibt editierbar (Status draft).
async function savePlan() {
    if (!canEditPlan() || busy) return;
    busy = true;
    const btn = $('#bpSave'); btn.disabled = true; const lbl = btn.textContent; btn.textContent = 'Saving…';
    try {
        const { changed, failed } = await persistRows();
        render();
        if (failed.length) notify.error(`Draft ${acadLabel(planYear)}: could not save ${failText(failed)}.`);
        else notify.success(changed ? `Draft ${acadLabel(planYear)} saved.` : 'No changes to save.');
    } catch (e) {
        notify.error('Saving failed: ' + e.message);
    } finally { busy = false; btn.disabled = false; btn.textContent = lbl; }
}

/**
 * Finalisieren: Werte sichern, alle Planzeilen des Jahres → Status final. Die finalisierte Planung
 * IST das genehmigte Budget dieses Jahres (approvedMapForYear; Budget.js und die iPad-API lesen es).
 */
async function finalizePlan() {
    if (!canEditPlan() || busy) return;
    busy = true;
    const btn = $('#bpFinalize'); if (btn) btn.disabled = true;
    try {
        const saved = await persistRows();
        if (saved.failed.length) {
            notify.error(`Not finalized — could not save ${failText(saved.failed)}.`);
            render();
            return;
        }
        const plans = plansByYear[planYear] || {};
        const planned = Object.entries(plans).filter(([, p]) => p && p.amount != null && p.amount !== '');
        const total = planned.reduce((a, [, p]) => a + (parseFloat(p.amount) || 0), 0);
        if (!planned.length) { notify.warning('No planned amounts.'); render(); return; }

        const running = academicYear().startYear;
        const message = `The plan (${planned.length} subcategories, total ${formatMoney(total)}) becomes the approved budget for ${acadLabel(planYear)}`
            + (planYear === running ? '.' : ` — the running ${acadLabel(running)} budget is not changed.`);
        const ok = await confirm({ title: `Finalize plan ${acadLabel(planYear)}`, message, confirmText: 'Finalize' });
        if (!ok) { render(); return; }

        const failures = [];
        // Status aller Planzeilen des Jahres → final (ein Bulk-Request)
        try {
            await bulkPut(PLAN_TABLE, Object.values(plans).filter(p => p?.id).map(p => ({ id: p.id, fields: { Status: 'final' } })));
        } catch (e) { logger.error('[BudgetPlanning] finalize status', e); failures.push('plan status: ' + e.message); }

        await loadPlans();
        render();
        if (failures.length) {
            notify.error(`Finalizing ${acadLabel(planYear)} was incomplete (${failures.join('; ')}). Please check and try again.`);
            return;
        }
        notify.success(`Plan ${acadLabel(planYear)} finalized as the approved budget for that year.`);
        // Hauptansicht informieren (Budget.js lädt neu + rendert das Jahr).
        document.dispatchEvent(new CustomEvent('budget-plan-finalized', { detail: { year: planYear } }));
    } catch (e) {
        notify.error('Finalizing failed: ' + e.message);
    } finally { busy = false; if (btn) btn.disabled = false; }
}

// Wieder öffnen: Status zurück auf draft → Felder editierbar.
async function reopenPlan() {
    if (!canEditPlan() || busy) return;
    const ok = await confirm({
        title: `Reopen plan ${acadLabel(planYear)}`,
        message: `The plan becomes editable again (draft). Until it is finalized again, ${acadLabel(planYear)} has no approved budget.`,
        confirmText: 'Reopen'
    });
    if (!ok) return;
    busy = true;
    try {
        await loadPlans();
        const plans = plansByYear[planYear] || {};
        await bulkPut(PLAN_TABLE, Object.values(plans).filter(p => p?.id).map(p => ({ id: p.id, fields: { Status: 'draft' } })));
        await loadPlans();
        render();
        notify.info(`Plan ${acadLabel(planYear)} reopened as draft.`);
        document.dispatchEvent(new CustomEvent('budget-plan-finalized', { detail: { year: planYear, reopened: true } }));
    } catch (e) {
        await loadPlans().catch(() => {});
        render();
        notify.error('Reopening failed: ' + e.message);
    } finally { busy = false; }
}
