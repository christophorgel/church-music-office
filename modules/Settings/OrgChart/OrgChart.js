/**
 * /modules/Settings/OrgChart/OrgChart.js
 * Organigramm als Baum: Positionen stufenweise (Pastor → Music Director → Staff), darunter die
 * Bänder der Gruppen (chart.groups: Section Leaders nach Stimmen, Cantors). Die Gruppen berichten
 * direkt an ihre Position (group.reportsTo), stehen aber eine Stufe tiefer: ihre Linien hängen an
 * der Sammelschiene der Position und laufen außen an der Staff-Reihe vorbei nach unten.
 * Positionen mit `beside: 'left'|'right'` stehen neben ihrer Vorgesetzten-Position in derselben
 * Reihe und zeigen mit einem Pfeil zu ihr (z. B. Finance/Facilities neben dem Pastor).
 * `side: 'left'|'right'` stellt eine normale Position an den Rand ihrer Reihe; eine unsichtbare
 * Platzhalter-Karte auf der Gegenseite hält die übrigen Karten mittig. `also: [id, …]` zieht eine
 * gestrichelte Querverbindung zu weiteren Positionen derselben Reihe (z. B. Funeral Coordinator:
 * berichtet an den Pastor, arbeitet mit dem Music Director).
 *
 * Verbindungslinien zeichnet ein SVG hinter den Karten. Gemessen wird über offsetLeft/offsetTop
 * (CSS-Pixel), nicht getBoundingClientRect — die App läuft mit CSS-zoom (styles/ui-zoom.css).
 *
 * Lebenszyklus: init() rendert bei jedem Besuch aus `state` neu (frisches Markup von app.js).
 */
import { escapeHtml } from '/src/core/utils.js';
import { logger } from '/src/core/logger.js';
import { smsHref } from '/src/core/text-message.js';

const API = '/api/org-chart.php';
const VOICES = [
    { key: 'S', name: 'Soprano', color: 'soprano' },
    { key: 'A', name: 'Alto', color: 'alto' },
    { key: 'T', name: 'Tenor', color: 'tenor' },
    { key: 'B', name: 'Bass', color: 'bass' },
];

const state = { data: null, observer: null };

// ── Daten ────────────────────────────────────────────────
async function loadData() {
    const res = await fetch(API, { credentials: 'same-origin' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
    state.data = data;
}

function voiceColor(label) {
    const vc = state.data?.voiceColors || {};
    const v = VOICES.find(x => x.key === String(label || '').charAt(0).toUpperCase());
    return (v && vc[v.color]) || vc.default || '#64748b';
}

/** Tiefe je Position aus der reportsTo-Kette (Zyklen/fehlende Eltern → Wurzel); `beside` bleibt
 *  in der Reihe der Vorgesetzten. Reihenfolge je Reihe: links daneben · normal · rechts daneben. */
function tiersOf(nodes) {
    const byId = new Map(nodes.map(n => [n.id, n]));
    const depth = (n, seen = new Set()) => {
        if (!n.reportsTo || !byId.has(n.reportsTo) || seen.has(n.id)) return 0;
        seen.add(n.id);
        return (n.beside ? 0 : 1) + depth(byId.get(n.reportsTo), seen);
    };
    const tiers = [];
    nodes.forEach(n => { const d = depth(n); (tiers[d] ||= []).push(n); });
    const rank = n => { const s = n.beside || n.side; return s === 'left' ? 0 : s === 'right' ? 2 : 1; };
    return tiers.filter(Boolean).map(t => t.map((n, i) => [n, i]).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map(x => x[0]));
}

// ── Render ───────────────────────────────────────────────
function fullName(p, prefix = '') {
    if (!p) return 'Vacant';
    return [prefix, p.Vorname, p.Nachname].filter(Boolean).join(' ');
}

function avatar(p, size) {
    if (!p) return `<span class="org-avatar is-vacant org-av-${size}">?</span>`;
    if (p.ProfilePhoto) {
        return `<img class="org-avatar org-av-${size}" alt="" loading="lazy"
                     src="/api/profile-photo.php?id=${p.id}&v=${encodeURIComponent(p.ProfilePhoto)}">`;
    }
    const ini = `${(p.Vorname || '').charAt(0)}${(p.Nachname || '').charAt(0)}`.toUpperCase();
    return `<span class="org-avatar org-av-${size}">${escapeHtml(ini)}</span>`;
}

function contactLinks(p) {
    if (!p) return '';
    const out = [];
    if (p.Email) out.push(`<a href="mailto:${escapeHtml(p.Email)}" title="${escapeHtml(p.Email)}">✉</a>`);
    if (p.Phone) out.push(`<a href="tel:${escapeHtml(p.Phone.replace(/[^\d+]/g, ''))}" title="${escapeHtml(p.Phone)}">☎</a>`);
    const sms = smsHref(p.Phone);   // 💬 öffnet die Nachrichten-App (seit 21.11.2026)
    if (sms) out.push(`<a href="${escapeHtml(sms)}" title="Text ${escapeHtml(p.Phone)} (opens Messages)">💬</a>`);
    return out.length ? `<div class="org-contact">${out.join('')}</div>` : '';
}

function nodeCard(n, tierIdx) {
    const p = state.data.people?.[n.userId];
    const titles = (n.titles || []).map(t => `<span class="org-title">${escapeHtml(t)}</span>`).join('');
    // Doppelrolle: Staff-Position UND Section Leader/Cantor → Hinweis mit Stimmfarbe
    const active = p && Number(p.Aktiv) === 1;
    const tags = [
        active && Number(p.SectionLeader) === 1 ? `Section Leader${p.Voice ? ` · ${escapeHtml(p.Voice)}` : ''}` : '',
        active && Number(p.Cantor) === 1 ? 'Cantor' : '',
    ].filter(Boolean);
    const sl = tags.length
        ? `<div class="org-tags">${tags.map(t => `<span class="org-sl-tag" style="--vc:${voiceColor(p.Voice)}">${t}</span>`).join('')}</div>`
        : '';
    const accent = n.accent || (tierIdx === 0 ? 'top' : 'staff');
    return `<div class="org-card org-accent-${escapeHtml(accent)}" data-node="${escapeHtml(n.id)}">
        ${avatar(p, 'lg')}
        <div class="org-name">${escapeHtml(fullName(p, n.prefix))}</div>
        <div class="org-titles">${titles}</div>
        ${sl}
        ${contactLinks(p)}
    </div>`;
}

/** Weitere Rollen einer Person als kleine Marken im Gruppen-Band (die eigene Gruppe nicht). */
function otherRoles(p, source, staffIds) {
    const out = [];
    if (staffIds.has(String(p.id))) out.push('Staff');
    if (source !== 'sectionLeader' && Number(p.SectionLeader) === 1) out.push('SL');
    if (source !== 'cantor' && Number(p.Cantor) === 1) out.push('Cantor');
    return out;
}

function chip(p, source, staffIds) {
    const roles = otherRoles(p, source, staffIds);
    return `<div class="org-chip${roles.includes('Staff') ? ' is-staff' : ''}" style="--vc:${voiceColor(p.Voice)}"
                 ${roles.includes('Staff') ? 'title="Also holds a staff position (see above)"' : ''}>
        ${avatar(p, 'sm')}
        <span class="org-chip-name">${escapeHtml(fullName(p))}</span>
        ${p.Voice ? `<span class="org-chip-voice">${escapeHtml(p.Voice)}</span>` : ''}
        ${roles.map(r => `<span class="org-chip-role" title="${r === 'SL' ? 'Section Leader' : r}">${r}</span>`).join('')}
    </div>`;
}

function groupBand(g) {
    const people = state.data.groups?.[g.userIds ? g.id : g.source] || [];
    const nodes = state.data.chart.nodes || [];
    const staffIds = new Set(nodes.map(n => String(n.userId)));
    const boss = nodes.find(n => n.id === g.reportsTo);
    const bossTitle = boss?.titles?.[0] || '';

    let body;
    if (g.byVoice) {
        const cols = VOICES.map(v => ({ ...v, people: [] }));
        const other = { key: '', name: 'Voice not set', people: [] };
        people.forEach(p => {
            (cols.find(c => c.key === String(p.Voice || '').charAt(0).toUpperCase()) || other).people.push(p);
        });
        if (other.people.length) cols.push(other);
        body = `<div class="org-voices">${cols.map(c => `
            <div class="org-voice" style="--vc:${c.key ? voiceColor(c.key) : '#94a3b8'}">
                <div class="org-voice-hd">${escapeHtml(c.name)}</div>
                ${c.people.length ? c.people.map(p => chip(p, g.source, staffIds)).join('') : '<div class="org-chip-empty">—</div>'}
            </div>`).join('')}</div>`;
    } else {
        body = `<div class="org-list">${people.length ? people.map(p => chip(p, g.source, staffIds)).join('') : '<div class="org-chip-empty">—</div>'}</div>`;
    }

    return `<section class="org-band${g.byVoice ? ' is-wide' : ''}" data-group="${escapeHtml(g.id)}">
        <header class="org-band-hd">
            <h3>${escapeHtml(g.title || g.id)}</h3>
            ${bossTitle ? `<span>report directly to the ${escapeHtml(bossTitle)}</span>` : ''}
        </header>
        ${body}
    </section>`;
}

function render() {
    const canvas = document.getElementById('orgCanvas');
    if (!canvas) return;
    const nodes = state.data?.chart?.nodes || [];
    if (!nodes.length) {
        canvas.innerHTML = '<div class="org-empty">No positions defined yet.</div>';
        return;
    }
    const tiers = tiersOf(nodes);
    const groups = state.data.chart.groups || [];
    canvas.innerHTML = `
        <svg class="org-lines" id="orgLines" aria-hidden="true">
            <defs><marker id="orgArrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                <path d="M0 0L10 5L0 10z" /></marker></defs>
            <path class="org-tree" /><path class="org-also" /><g class="org-arrows"></g>
        </svg>
        ${tiers.map((t, i) => tierHtml(t, i)).join('')}
        ${groups.length ? `<div class="org-bands">${groups.map(groupBand).join('')}</div>` : ''}`;

    canvas.querySelectorAll('img.org-avatar').forEach(img => img.addEventListener('error', () => {
        img.replaceWith(Object.assign(document.createElement('span'), { className: img.className, textContent: '·' }));
    }, { once: true }));

    // Neu zeichnen, sobald sich Größen ändern (Modul-CSS lädt asynchron nach, Fotos, Fensterbreite)
    state.observer?.disconnect();
    state.observer = new ResizeObserver(() => requestAnimationFrame(drawLines));
    state.observer.observe(canvas);
    canvas.querySelectorAll('.org-card, .org-band').forEach(el => state.observer.observe(el));
    drawLines();
}

/** Eine Reihe; `side`-Positionen ohne Gegenstück bekommen einen unsichtbaren Platzhalter gegenüber. */
function tierHtml(t, i) {
    const count = s => t.filter(n => !n.beside && n.side === s).length;
    const pad = k => '<div class="org-card org-spacer" aria-hidden="true"></div>'.repeat(Math.max(0, k));
    const wide = t.some(n => n.beside || n.side || n.also?.length);
    return `<div class="org-tier${wide ? ' has-beside' : ''}">${pad(count('right') - count('left'))}${t.map(n => nodeCard(n, i)).join('')}${pad(count('left') - count('right'))}</div>`;
}

// ── Linien ───────────────────────────────────────────────
/** Position relativ zum Canvas in CSS-Pixeln (unabhängig von CSS-zoom). */
function box(el, canvas) {
    let x = 0, y = 0, cur = el;
    while (cur && cur !== canvas) { x += cur.offsetLeft; y += cur.offsetTop; cur = cur.offsetParent; }
    return { x, y, w: el.offsetWidth, h: el.offsetHeight, cx: x + el.offsetWidth / 2 };
}

function drawLines() {
    const canvas = document.getElementById('orgCanvas');
    const svg = document.getElementById('orgLines');
    if (!canvas || !svg || !state.data) return;
    const W = canvas.scrollWidth, H = canvas.scrollHeight;
    svg.setAttribute('width', W); svg.setAttribute('height', H);
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);

    const nodes = state.data.chart?.nodes || [];
    const card = id => canvas.querySelector(`.org-card[data-node="${CSS.escape(id)}"]`);
    const paths = [];

    // Eltern → Kinder: senkrecht runter, Sammelschiene auf halber Höhe, senkrecht zu jedem Kind.
    // Kind mit `arrow: true`: sein Weg zur Vorgesetzten wird ein Pfeil (Spitze an deren Karte).
    const arrows = [];
    const buses = new Map();   // parentId → y der Schiene
    new Set(nodes.map(n => n.reportsTo).filter(Boolean)).forEach(pid => {
        const pEl = card(pid);
        const kidNodes = nodes.filter(n => n.reportsTo === pid && !n.beside && card(n.id));
        if (!pEl || !kidNodes.length) return;
        const p = box(pEl, canvas);
        const ks = kidNodes.map(n => ({ ...box(card(n.id), canvas), arrow: !!n.arrow }));
        const top = Math.min(...ks.map(k => k.y));
        const busY = Math.round(p.y + p.h + (top - p.y - p.h) / 2);
        buses.set(pid, busY);
        const plain = ks.filter(k => !k.arrow);
        if (plain.length) {
            paths.push(`M${p.cx} ${p.y + p.h}V${busY}`);
            const xs = [p.cx, ...plain.map(k => k.cx)];
            if (Math.min(...xs) < Math.max(...xs)) paths.push(`M${Math.min(...xs)} ${busY}H${Math.max(...xs)}`);
            plain.forEach(k => paths.push(`M${k.cx} ${busY}V${k.y}`));
        }
        ks.filter(k => k.arrow).forEach(k => arrows.push(`M${k.cx} ${k.y}V${busY}H${p.cx}V${p.y + p.h + 2}`));
    });

    // Daneben stehende Positionen: waagerechter Pfeil zur Vorgesetzten auf Höhe ihrer Mitte
    nodes.filter(n => n.beside && n.reportsTo).forEach(n => {
        const sEl = card(n.id), pEl = card(n.reportsTo);
        if (!sEl || !pEl) return;
        const s = box(sEl, canvas), p = box(pEl, canvas);
        const y = Math.round(p.y + p.h / 2);
        arrows.push(s.cx < p.cx ? `M${s.x + s.w} ${y}H${p.x - 2}` : `M${s.x} ${y}H${p.x + p.w + 2}`);
    });

    // Querverbindungen (`also`): gestrichelt zwischen den einander zugewandten Kanten, auf halber Höhe
    const links = [];
    nodes.filter(n => Array.isArray(n.also)).forEach(n => n.also.forEach(oid => {
        const aEl = card(n.id), bEl = card(oid);
        if (!aEl || !bEl) return;
        const a = box(aEl, canvas), b = box(bEl, canvas);
        const y = Math.round(Math.max(a.y, b.y) + Math.min(a.h, b.h) / 2);
        const [l, r] = a.cx < b.cx ? [a, b] : [b, a];
        links.push(`M${l.x + l.w} ${y}H${r.x}`);
    }));

    // Gruppen: an der Schiene ihrer Position, außen an der Staff-Reihe vorbei (ganz links und ganz
    // rechts) nach unten, dort eine zweite Schiene knapp über den Bändern, von der jedes Band mittig hängt.
    const byBoss = new Map();
    (state.data.chart?.groups || []).forEach(g => {
        const el = canvas.querySelector(`.org-band[data-group="${CSS.escape(g.id)}"]`);
        if (el && card(g.reportsTo)) (byBoss.get(g.reportsTo) || byBoss.set(g.reportsTo, []).get(g.reportsTo)).push(box(el, canvas));
    });
    const inset = 28;
    byBoss.forEach((bands, bossId) => {
        const p = box(card(bossId), canvas);
        const lowY = Math.min(...bands.map(b => b.y)) - 16;
        const lx = Math.min(...bands.map(b => b.x)) + inset;
        const rx = Math.max(...bands.map(b => b.x + b.w)) - inset;
        const busY = buses.get(bossId);
        if (busY === undefined) {
            paths.push(`M${p.cx} ${p.y + p.h}V${lowY}`);        // keine Staff-Reihe: gerade runter
        } else {
            paths.push(`M${Math.min(lx, p.cx)} ${busY}H${Math.max(rx, p.cx)}`, `M${lx} ${busY}V${lowY}`, `M${rx} ${busY}V${lowY}`);
        }
        const xs = bands.map(b => b.cx);
        paths.push(`M${Math.min(lx, p.cx, ...xs)} ${lowY}H${Math.max(rx, p.cx, ...xs)}`);
        bands.forEach(b => paths.push(`M${b.cx} ${lowY}V${b.y}`));
    });

    svg.querySelector('.org-tree')?.setAttribute('d', paths.join(' '));
    svg.querySelector('.org-also')?.setAttribute('d', links.join(' '));
    // je Pfeil ein eigener Pfad — marker-end sitzt sonst nur am Ende des letzten Teilstücks
    const g = svg.querySelector('.org-arrows');
    if (g) g.innerHTML = arrows.map(d => `<path d="${d}" marker-end="url(#orgArrow)" />`).join('');
}

// ── Init ─────────────────────────────────────────────────
export default async function init() {
    if (state.data) render();
    try {
        await loadData();
        render();
    } catch (e) {
        logger.error('OrgChart: load failed', e);
        const canvas = document.getElementById('orgCanvas');
        if (canvas && !state.data) canvas.innerHTML = `<div class="org-empty">Could not load: ${escapeHtml(e.message)}</div>`;
    }
}
