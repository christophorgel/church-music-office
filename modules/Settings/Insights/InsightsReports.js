/**
 * /modules/Settings/Insights/InsightsReports.js
 * Reports — Gottesdienste nach Typ, Kantoren-Einsätze, Chor-Anwesenheit, Monatsverlauf.
 * (Portiert aus modules/Settings/SettingsReports.js.)
 *
 * Datenquellen (dataService-Cache, kein Force-Reload pro Besuch):
 *   Dienste, Benutzer, Absences, ServiceTypes, ServiceChoirs, ChoirMembers, Choirs, VoiceParts
 *
 * Regeln:
 *   - Probe = ServiceTypes.Category 'rehearsal' (keine festen Typ-Codes).
 *   - Chor eines Dienstes = ServiceChoirs-Junction. Dienste.ServiceChoirs wird bewusst NICHT gelesen:
 *     das Rückverweis-Feld enthält gemischt Junction- und Chor-IDs und ist nicht verlässlich.
 *   - Chor-Mitglieder = ChoirMembers mit Active (Benutzer aktiv), Stimme über VoiceID → VoiceParts.
 *   - Anwesenheit nur für Dienste bis heute; Zählungen enthalten geplante Dienste im Zeitraum.
 *   - Datumsvergleich als 'YYYY-MM-DD'-String (kein new Date('YYYY-MM-DD') → kein UTC-Versatz).
 */

import { dataService } from '/src/core/data-service.js';
import { escapeHtml } from '/src/core/utils.js';
import { parishToday, formatMonth } from '/src/core/parish-time.js';
import { drawStackedBars, kpiCard } from '/modules/Settings/Insights/InsightsShared.js';

const isOn = v => v === true || v === 1 || v === '1' || v === 'true';
const isActiveUser = u => !(u.Aktiv === false || u.Aktiv === 0 || u.Aktiv === '0' || u.Aktiv === 'false');
const idOf = r => String(r.id ?? '');
const dayOf = v => String(v || '').slice(0, 10);
const fmtInt = n => Number(n || 0).toLocaleString('en-US');
const userName = u => `${u.Vorname || ''} ${u.Nachname || ''}`.trim();
const REJECTED = new Set(['rejected', 'declined', 'denied']);

export async function render(ctx) {
    const [services, users, absences, serviceTypes, serviceChoirs, choirMembers, choirs, voiceParts] = await Promise.all([
        dataService.load('Dienste'),
        dataService.load('Benutzer'),
        dataService.load('Absences'),
        dataService.load('ServiceTypes'),
        dataService.load('ServiceChoirs'),
        dataService.load('ChoirMembers'),
        dataService.load('Choirs'),
        dataService.load('VoiceParts'),
    ]);
    if (!ctx.isCurrent()) return;

    const model = buildModel(ctx.period, {
        services: services || [], users: users || [], absences: absences || [],
        serviceTypes: serviceTypes || [], serviceChoirs: serviceChoirs || [],
        choirMembers: choirMembers || [], choirs: choirs || [], voiceParts: voiceParts || [],
    });

    ctx.host.innerHTML = `
        <div class="insights-reports">
            ${renderSummary(model)}
            <div class="insights-grid">
                ${renderServiceTypes(model)}
                ${renderCantors(model)}
                ${renderAttendance(model)}
                ${renderMonthly(model)}
            </div>
        </div>
    `;

    if (model.months.length) {
        const canvas = ctx.host.querySelector('#insightsMonthlyChart');
        await drawStackedBars('reports-monthly', canvas,
            model.months.map(m => m.label),
            [
                { label: 'Services with choir', data: model.months.map(m => m.withChoir) },
                { label: 'Services without choir', data: model.months.map(m => m.regular) },
                { label: 'Rehearsals', data: model.months.map(m => m.rehearsals) },
            ],
            { valueFormat: fmtInt });
    }
}

// ============================================================
// BERECHNUNG
// ============================================================

/** ServiceTypes.Features ist JSON-Text ({hasCantor, hasColor, …}). */
function typeFeatures(t) {
    if (!t?.Features) return {};
    if (typeof t.Features === 'object') return t.Features;
    try { return JSON.parse(t.Features) || {}; } catch { return {}; }
}

function buildModel(period, data) {
    const today = parishToday();
    const inPeriod = d => d && (!period.since || d >= period.since) && (!period.until || d <= period.until);

    const typeById = new Map(data.serviceTypes.map(t => [idOf(t), {
        name: t.Service || `Type ${idOf(t)}`,
        category: String(t.Category || 'service').toLowerCase(),
        hasCantor: typeFeatures(t).hasCantor === true,
    }]));
    const isRehearsal = s => typeById.get(String(s.Auswahl ?? ''))?.category === 'rehearsal';

    // Dienst → Chöre (Junction)
    const choirsByService = new Map();
    for (const sc of data.serviceChoirs) {
        const did = String(sc.DiensteID ?? '');
        if (!did) continue;
        if (!choirsByService.has(did)) choirsByService.set(did, new Set());
        choirsByService.get(did).add(String(sc.ChoirID ?? ''));
    }

    const periodServices = data.services.filter(s => inPeriod(dayOf(s.Datum)));
    const pastServices = periodServices.filter(s => dayOf(s.Datum) <= today);
    const worship = periodServices.filter(s => !isRehearsal(s));
    const rehearsals = periodServices.length - worship.length;
    const planned = periodServices.length - pastServices.length;

    // ── Service-Typen ──
    const typeCounts = new Map();
    for (const s of periodServices) {
        const key = String(s.Auswahl ?? '');
        typeCounts.set(key, (typeCounts.get(key) || 0) + 1);
    }
    const types = [...typeCounts.entries()]
        .map(([id, count]) => ({ name: typeById.get(id)?.name || (id ? `Type ${id}` : 'Unknown type'), count }))
        .sort((a, b) => b.count - a.count);
    const withChoir = worship.filter(s => choirsByService.has(idOf(s))).length;

    // ── Kantoren ──
    const usersById = new Map(data.users.map(u => [idOf(u), u]));
    const cantorCounts = new Map();
    for (const u of data.users) {
        if (isOn(u.Kantor) && isActiveUser(u)) cantorCounts.set(idOf(u), 0);
    }
    // Offen zählt nur, wo laut Service-Typ ein Kantor gehört (Features.hasCantor) und die Musik
    // bei uns liegt — Schulgottesdienste, Konzerte und „Not responsible“ brauchen keinen.
    // Vergangene ohne Kantor = echte Lücke, künftige = noch nicht eingeteilt.
    let withoutCantor = 0;
    let openUpcoming = 0;
    for (const s of worship) {
        const uid = String(s.BenutzerID ?? '');
        if (uid && uid !== '0') {
            cantorCounts.set(uid, (cantorCounts.get(uid) || 0) + 1);
            continue;
        }
        if (!typeById.get(String(s.Auswahl ?? ''))?.hasCantor || isOn(s.NotResponsible)) continue;
        if (dayOf(s.Datum) < today) withoutCantor++;
        else openUpcoming++;
    }
    const cantors = [...cantorCounts.entries()]
        .map(([id, count]) => ({ name: usersById.has(id) ? (userName(usersById.get(id)) || 'Unknown') : 'Unknown', count }))
        .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
    const assigned = cantors.reduce((sum, c) => sum + c.count, 0);
    const avgPerCantor = cantors.length ? assigned / cantors.length : 0;

    // ── Chor-Anwesenheit (nur vergangene Dienste) ──
    const voiceLabel = new Map(data.voiceParts.map(v => [idOf(v), v.Label || v.Voice || '']));
    const membersByChoir = new Map();
    const voiceByUser = new Map();
    for (const m of data.choirMembers) {
        if (!isOn(m.Active)) continue;
        const uid = String(m.BenutzerID ?? '');
        const u = usersById.get(uid);
        if (!u || !isActiveUser(u)) continue;
        const cid = String(m.ChoirID ?? '');
        if (!membersByChoir.has(cid)) membersByChoir.set(cid, new Set());
        membersByChoir.get(cid).add(uid);
        if (m.VoiceID && !voiceByUser.has(uid)) voiceByUser.set(uid, voiceLabel.get(String(m.VoiceID)) || '');
    }

    const pastIds = new Set(pastServices.map(idOf));
    const absencesByService = new Map();   // did → Set(uid) (doppelte Meldungen zählen einmal)
    for (const a of data.absences) {
        const did = String(a.DiensteID ?? '');
        if (!pastIds.has(did) || REJECTED.has(String(a.Status || '').toLowerCase())) continue;
        if (!absencesByService.has(did)) absencesByService.set(did, new Set());
        absencesByService.get(did).add(String(a.BenutzerID ?? ''));
    }

    const choirNames = new Map(data.choirs.map(c => [idOf(c), c.Name || `Choir ${idOf(c)}`]));
    const choirRows = [];
    const perChoir = new Map();   // cid → { services, members, absences }
    for (const s of pastServices) {
        const set = choirsByService.get(idOf(s));
        if (!set) continue;
        const absent = absencesByService.get(idOf(s)) || new Set();
        for (const cid of set) {
            const members = membersByChoir.get(cid) || new Set();
            const row = perChoir.get(cid) || { services: 0, possible: 0, absences: 0 };
            row.services++;
            row.possible += members.size;
            for (const uid of absent) if (members.has(uid)) row.absences++;
            perChoir.set(cid, row);
        }
    }
    let totalPossible = 0;
    let totalAbsent = 0;
    for (const [cid, row] of perChoir) {
        totalPossible += row.possible;
        totalAbsent += row.absences;
        choirRows.push({
            name: choirNames.get(cid) || `Choir ${cid}`,
            services: row.services,
            members: (membersByChoir.get(cid) || new Set()).size,
            absences: row.absences,
            rate: row.possible ? Math.round(((row.possible - row.absences) / row.possible) * 100) : null,
        });
    }
    choirRows.sort((a, b) => b.services - a.services || a.name.localeCompare(b.name));
    const attendanceRate = totalPossible ? Math.round(((totalPossible - totalAbsent) / totalPossible) * 100) : null;

    const absentCount = new Map();
    let unlinkedAbsences = 0;
    for (const [did, set] of absencesByService) {
        if (!choirsByService.has(did)) unlinkedAbsences += set.size;
        for (const uid of set) absentCount.set(uid, (absentCount.get(uid) || 0) + 1);
    }
    const topAbsentees = [...absentCount.entries()]
        .map(([uid, count]) => {
            const u = usersById.get(uid);
            const voice = voiceByUser.get(uid) || (u?.VoiceID ? voiceLabel.get(String(u.VoiceID)) : '') || '';
            return { name: u ? (userName(u) || 'Unknown') : 'Unknown', voice, count };
        })
        .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
        .slice(0, 10);

    // ── Monatsverlauf ──
    const monthMap = new Map();
    for (const s of periodServices) {
        const ym = dayOf(s.Datum).slice(0, 7);
        if (!/^\d{4}-\d{2}$/.test(ym)) continue;
        const m = monthMap.get(ym) || { withChoir: 0, regular: 0, rehearsals: 0 };
        if (isRehearsal(s)) m.rehearsals++;
        else if (choirsByService.has(idOf(s))) m.withChoir++;
        else m.regular++;
        monthMap.set(ym, m);
    }
    const months = [...monthMap.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([ym, m]) => ({ ...m, label: formatMonth(ym.slice(0, 7), 'short') }));

    return {
        total: periodServices.length, worship: worship.length, rehearsals, planned, withChoir,
        types, cantors, assigned, avgPerCantor, withoutCantor, openUpcoming,
        choirRows, attendanceRate, pastCount: pastServices.length, topAbsentees, unlinkedAbsences,
        months,
    };
}

// ============================================================
// DARSTELLUNG
// ============================================================

function renderSummary(m) {
    return `
        <div class="ip-summary-grid insights-summary">
            ${kpiCard('Services', fmtInt(m.worship), { tint: 'blue' })}
            ${kpiCard('Rehearsals', fmtInt(m.rehearsals), { tint: 'green' })}
            ${kpiCard('Planned', fmtInt(m.planned), { tint: 'amber', sub: 'after today' })}
            ${kpiCard('Choir attendance', m.attendanceRate === null ? '—' : `${m.attendanceRate}%`, { tint: 'purple', sub: 'past services' })}
        </div>`;
}

function bars(rows, { warnHigh = null, warnLow = null } = {}) {
    if (!rows.length) return '<p class="insights-empty">No data for this period.</p>';
    const max = Math.max(...rows.map(r => r.count), 1);
    return `<div class="insights-bars">${rows.map(r => {
        const cls = warnHigh !== null && r.count > warnHigh ? ' is-high' : warnLow !== null && r.count < warnLow ? ' is-low' : '';
        return `
            <div class="insights-bar-row">
                <span class="insights-bar-label" title="${escapeHtml(r.name)}">${escapeHtml(r.name)}</span>
                <span class="insights-bar-track"><span class="insights-bar${cls}" style="width:${((r.count / max) * 100).toFixed(1)}%"></span></span>
                <span class="insights-bar-value">${fmtInt(r.count)}</span>
            </div>`;
    }).join('')}</div>`;
}

function stat(label, value, warn = false) {
    return `<div class="insights-stat${warn ? ' is-warning' : ''}"><span class="insights-stat-value">${escapeHtml(String(value))}</span><span class="insights-stat-label">${escapeHtml(label)}</span></div>`;
}

function renderServiceTypes(m) {
    return `
        <section class="insights-card">
            <h3>Service Types</h3>
            ${bars(m.types)}
            <div class="insights-stats">
                ${stat('Incl. rehearsals', fmtInt(m.total))}
                ${stat('With choir', fmtInt(m.withChoir))}
                ${stat('Without choir', fmtInt(m.worship - m.withChoir))}
            </div>
        </section>`;
}

function renderCantors(m) {
    const avg = m.avgPerCantor;
    return `
        <section class="insights-card">
            <h3>Cantor Assignments</h3>
            ${bars(m.cantors.slice(0, 12), { warnHigh: avg * 1.3, warnLow: avg * 0.7 })}
            <div class="insights-stats">
                ${stat('Assigned', fmtInt(m.assigned))}
                ${stat('Avg per cantor', avg.toLocaleString('en-US', { maximumFractionDigits: 1 }))}
                ${stat('Missing (past)', fmtInt(m.withoutCantor), m.withoutCantor > 0)}
                ${stat('Not yet assigned', fmtInt(m.openUpcoming))}
            </div>
            <p class="insights-hint">Only service types that need a cantor are counted (no rehearsals, School Masses, concerts or services we are not responsible for). Bars above 130% of the average are highlighted.</p>
        </section>`;
}

function renderAttendance(m) {
    const choirTable = m.choirRows.length ? `
        <div class="insights-table-wrap">
            <table class="data-table">
                <thead><tr><th>Choir</th><th class="num">Services</th><th class="num">Members</th><th class="num">Absences</th><th class="num">Attendance</th></tr></thead>
                <tbody>${m.choirRows.map(r => `
                    <tr>
                        <td>${escapeHtml(r.name)}</td>
                        <td class="num">${fmtInt(r.services)}</td>
                        <td class="num">${fmtInt(r.members)}</td>
                        <td class="num">${fmtInt(r.absences)}</td>
                        <td class="num">${r.rate === null ? '—' : `${r.rate}%`}</td>
                    </tr>`).join('')}
                </tbody>
            </table>
        </div>` : '<p class="insights-empty">No past services with an assigned choir in this period.</p>';

    const absentees = m.topAbsentees.length ? `
        <div class="insights-table-wrap">
            <table class="data-table">
                <thead><tr><th>Most absences</th><th>Voice</th><th class="num">Absences</th></tr></thead>
                <tbody>${m.topAbsentees.map(a => `
                    <tr>
                        <td>${escapeHtml(a.name)}</td>
                        <td>${a.voice ? `<span class="ip-pill tint-slate">${escapeHtml(a.voice)}</span>` : ''}</td>
                        <td class="num">${fmtInt(a.count)}</td>
                    </tr>`).join('')}
                </tbody>
            </table>
        </div>` : '<p class="insights-empty">No absences recorded.</p>';

    return `
        <section class="insights-card is-wide">
            <h3>Choir Attendance</h3>
            <div class="insights-split">
                <div>${choirTable}</div>
                <div>${absentees}</div>
            </div>
            <p class="insights-hint">Past services only (${fmtInt(m.pastCount)}), based on active choir members.${m.unlinkedAbsences ? ` ${fmtInt(m.unlinkedAbsences)} absences belong to services without an assigned choir.` : ''}</p>
        </section>`;
}

function renderMonthly(m) {
    return `
        <section class="insights-card is-wide">
            <h3>Monthly Activity</h3>
            ${m.months.length
                ? '<div class="insights-chart"><canvas id="insightsMonthlyChart" aria-label="Services and rehearsals per month" role="img"></canvas></div>'
                : '<p class="insights-empty">No services in this period.</p>'}
        </section>`;
}
