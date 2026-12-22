/**
 * /modules/Choir/SeatingChart.js
 * Seating Chart Editor for Choir Module
 * Provides visual seat arrangement with drag & drop member assignment
 */

import { $, $$, escapeHtml, debounce } from '/src/core/utils.js';
import { formatInstant, parishToday } from '/src/core/parish-time.js';
import { notify } from '/src/core/notifications.js';
import { logger } from '/src/core/logger.js';
import { confirm } from '/src/core/confirmDialog.js';
import { isSectionLeader } from '/src/core/user-roles.js';
import { authService } from '/src/core/auth-service.js';

const SEATING_ENDPOINT = '/src/server/seating.php';
// Wochenpläne je Termin (14.10.2026): Termine, Abwesenheiten und Todos über api/seating-todo.php
const SEATING_TODO_API = '/api/seating-todo.php';
const SEAT_W = 76;
const SEAT_H = 58;
const GRID = 20;

// Einrichtungsgegenstaende (Fluegel, Klavier) — feste Groessen je Typ, damit
// Anzeige und PDF-Export dieselbe Flaeche nutzen.
// Form als Draufsicht (Klaviatur oben, zum Chor): outline = Startpunkt + Segmente ['L', x, y] |
// ['C', x1, y1, x2, y2, x, y] in absoluten Koordinaten der Fläche; keys = Klaviatur-Rechteck.
// labelAt = Mittelpunkt der Beschriftung; sie steht wie der Schriftzug auf einer Klappe mit der
// Unterkante zu den Tasten (um 180° gedreht), beim Flügel mittig zwischen den Korpusrändern auf
// Höhe der Schrift (links 2, rechts ≈ 120 — die Bucht des Umrisses beginnt dort).
const FIXTURE_TYPES = {
    'grand-piano': {
        w: 160, h: 140, label: 'Grand Piano', fill: '#1f1f1f', labelAt: [60, 78],
        outline: [[2, 2], ['L', 158, 2], ['L', 158, 46], ['C', 158, 72, 118, 70, 104, 92],
                  ['C', 92, 112, 84, 138, 52, 138], ['C', 20, 138, 2, 128, 2, 104]],
        keys: { x: 7, y: 5, w: 146, h: 14 }
    },
    'piano': {
        w: 120, h: 44, label: 'Piano', fill: '#5a3d2b', labelAt: [60, 29],
        outline: [[0, 2], ['L', 7, 2], ['L', 7, 13], ['L', 113, 13], ['L', 113, 2], ['L', 120, 2],
                  ['L', 120, 44], ['L', 0, 44]],
        keys: { x: 7, y: 2, w: 106, h: 11 }
    },
    // Orgel-Spieltisch (14.10.2026): Gehäuse mit Wangen, zwei Manuale (extraKeys), Notenpult hinten
    'organ': {
        w: 136, h: 72, label: 'Organ', fill: '#4a3424', labelAt: [68, 52],
        outline: [[0, 0], ['L', 8, 0], ['L', 8, 4], ['L', 128, 4], ['L', 128, 0], ['L', 136, 0],
                  ['L', 136, 72], ['L', 0, 72]],
        keys: { x: 10, y: 5, w: 116, h: 11 },
        extraKeys: [{ x: 10, y: 18, w: 116, h: 11 }]
    }
};

/** Alle Klaviaturen eines Instruments (Orgel: mehrere Manuale). */
function fixtureKeyboards(def) { return [def.keys, ...(def.extraKeys || [])]; }

/** Weiße Tasten (Breite) und schwarze Tasten (Rechtecke) einer Klaviatur — für SVG und PDF. */
function fixtureKeys(k) {
    const n = Math.max(7, Math.round(k.w / 3.5));
    const kw = k.w / n;
    const black = [];
    for (let i = 0; i < n - 1; i++) {
        if ([0, 1, 3, 4, 5].includes(i % 7)) black.push({ x: k.x + (i + 1) * kw - kw * 0.3, y: k.y, w: kw * 0.6, h: k.h * 0.6 });
    }
    return { kw, black };
}

/** Inline-SVG der Draufsicht. */
function fixtureSvg(type, label) {
    const def = FIXTURE_TYPES[type] || FIXTURE_TYPES.piano;
    const [start, ...segs] = def.outline;
    const d = `M${start[0]} ${start[1]} ` + segs.map(([c, ...v]) => c + v.join(' ')).join(' ') + ' Z';
    const keyboards = fixtureKeyboards(def).map(k => `<rect x="${k.x}" y="${k.y}" width="${k.w}" height="${k.h}" fill="#fff" stroke="#000" stroke-width="0.6"/>
        ${fixtureKeys(k).black.map(b => `<rect x="${b.x.toFixed(1)}" y="${b.y}" width="${b.w.toFixed(1)}" height="${b.h.toFixed(1)}" fill="#111"/>`).join('')}`).join('');
    return `<svg class="sc-fixture-svg" viewBox="0 0 ${def.w} ${def.h}" width="${def.w}" height="${def.h}" aria-hidden="true">
        <path d="${d}" fill="${def.fill}" stroke="#000" stroke-width="1.5" stroke-linejoin="round"/>
        ${keyboards}
        <text x="${def.labelAt[0]}" y="${def.labelAt[1]}" transform="rotate(180 ${def.labelAt[0]} ${def.labelAt[1]})" text-anchor="middle" dominant-baseline="central" fill="#fff" font-size="10" font-weight="700" letter-spacing="0.5">${escapeHtml(label.toUpperCase())}</text>
    </svg>`;
}

function snap(v) { return Math.max(0, Math.round(v / GRID) * GRID); }
// Bogen-Vorlage: feiner runden, sonst wirken die Reihen auf dem 20er-Raster gezackt
function snapFine(v) { return Math.max(0, Math.round(v / 4) * 4); }
function layoutFixtures() {
    if (!Array.isArray(sc.activeLayout.fixtures)) sc.activeLayout.fixtures = [];
    return sc.activeLayout.fixtures;
}

/** Drehung in Grad im Uhrzeigersinn (0–359, Drehpunkt = Mitte) — alte Daten haben kein Feld. */
function fixtureRotation(f) { return Number.isFinite(f.rotation) ? f.rotation : 0; }
function normalizeAngle(a) { return ((Math.round(a) % 360) + 360) % 360; }

/** Umschließendes Rechteck des gedrehten Instruments (für Zentrierung, Begrenzung und PDF-Ausschnitt). */
function fixtureBox(f) {
    const def = FIXTURE_TYPES[f.type] || FIXTURE_TYPES.piano;
    const t = fixtureRotation(f) * Math.PI / 180;
    const hw = (Math.abs(Math.cos(t)) * def.w + Math.abs(Math.sin(t)) * def.h) / 2;
    const hh = (Math.abs(Math.sin(t)) * def.w + Math.abs(Math.cos(t)) * def.h) / 2;
    const cx = f.x + def.w / 2, cy = f.y + def.h / 2;
    return { minX: cx - hw, minY: cy - hh, maxX: cx + hw, maxY: cy + hh, cx, cy };
}

function positionFixtureEl(f) {
    const el = $('#scCanvas')?.querySelector(`[data-fixture-id="${f.id}"]`);
    if (!el) return;
    el.style.left = `${f.x + sc.offset.x}px`;
    el.style.top = `${f.y + sc.offset.y}px`;
    el.style.transform = `rotate(${fixtureRotation(f)}deg)`;
}

/** Instrument um delta Grad weiterdrehen (R / Shift+R, Kontextmenü). */
function rotateFixture(f, delta) {
    f.rotation = normalizeAngle(fixtureRotation(f) + delta);
    clampFixture(f);
    positionFixtureEl(f);
    autoSave();
}

// ============================================================
// MODULE STATE
// ============================================================

let sc = {
    choirId: null,
    choir: null,
    members: [],       // { id, userId, name, voice, mainVoice, isSL } — Chor + im Wochenplan die Substitutes des Termins (isGuest)
    baseMembers: [],   // nur die Chormitglieder
    pool: null,        // aktive Substitutes zum Hinzufügen (lazy, api/seating-todo.php?pool=1)
    voiceColors: {},
    data: null,        // { layouts: [], activeLayoutId }
    activeLayout: null,
    selectedSeats: new Set(),
    selectedFixture: null,   // id des angeklickten Flügels/Klaviers (Edit-Modus, Pfeiltasten)
    editMode: false,
    destroyed: false,
    collapsedVoices: {},
    offset: { x: 0, y: 0 }   // Versatz, mit dem die Anordnung in der Flaeche zentriert wird
};

// References for cleanup
let _cleanupFns = [];

// Auto-save debounced
const autoSave = debounce(saveToServer, 1500);

// ============================================================
// PUBLIC API
// ============================================================

export async function renderSeatingChart(choirId, choirState, VOICE_COLORS, opts = {}) {
    sc.destroyed = false;
    sc.choirId = choirId;
    sc.voiceColors = VOICE_COLORS;
    sc.selectedSeats = new Set();
    sc.editMode = false;
    sc.collapsedVoices = {};

    // Get choir from state
    sc.choir = choirState.choirs.find(c => String(c.id) === String(choirId));
    if (!sc.choir) {
        notify.error('Choir not found');
        return;
    }

    // Build member list
    buildMemberList(choirState);

    // Load seating data from server
    await loadSeatingData();
    leaveArchivedPlan();
    await loadGuests();

    // Render
    renderUI();

    // Aus einem Todo (#/Choir/<id>?seating=<DienstID>): Plan dieses Termins öffnen oder anlegen
    if (opts.dienstId) await openPlanDialog(Number(opts.dienstId));
}

export function destroySeatingChart() {
    sc.destroyed = true;
    sc.selectedSeats = new Set();
    sc.editMode = false;

    // Remove global listeners
    _cleanupFns.forEach(fn => fn());
    _cleanupFns = [];

    // Remove context menu if present
    document.querySelector('.sc-context-menu')?.remove();
}

// ============================================================
// DATA
// ============================================================

/** „S1 (high)" → Soprano … (auch für Substitutes, deren Stimme aus Benutzer.VoiceID kommt) */
function mainVoiceOf(voiceName) {
    if (!voiceName) return null;
    const v = voiceName.toUpperCase();
    if (v.startsWith('S') || v.includes('SOPRAN')) return 'Soprano';
    if (v.startsWith('A') || v.includes('ALT')) return 'Alto';
    if (v.startsWith('T') || v.includes('TENOR')) return 'Tenor';
    if (v.startsWith('B') || v.includes('BASS') || v.includes('BAR')) return 'Bass';
    return null;
}

function buildMemberList(choirState) {
    const choirMembers = choirState.choirMembers.filter(m =>
        String(m.ChoirID) === String(sc.choirId) &&
        m.Active !== false && m.Active !== 'false'
    );

    const getMainVoice = mainVoiceOf;

    sc.members = choirMembers.map(m => {
        const user = choirState.users.find(u => String(u.id) === String(m.BenutzerID));
        if (!user) return null;

        const voicePart = choirState.voiceParts.find(v => String(v.id) === String(user.VoiceID));
        const voiceName = voicePart?.Voice || '';

        return {
            id: Number(user.id),
            memberId: m.id,
            userId: user.id,
            firstName: user.Vorname || '',
            lastName: user.Nachname || '',
            name: `${user.Vorname || ''} ${user.Nachname || ''}`.trim() || 'Unknown',
            voice: voiceName,
            profileVoice: voiceName,
            mainVoice: getMainVoice(voiceName),
            isSL: isSectionLeader(user)
        };
    }).filter(Boolean).sort((a, b) => a.name.localeCompare(b.name));
    sc.baseMembers = sc.members;
}

/**
 * Wochenplan: Substitutes/Zusatzmusiker des Termins (Services → „Additional musicians", ServiceMusicians) als
 * zusätzliche Personen laden — sie erscheinen in „Substitutes this time" und lassen sich auf Plätze ziehen.
 */
async function loadGuests() {
    sc.members = sc.baseMembers;
    if (!isPlan(sc.activeLayout)) return;
    try {
        const d = await seatingApi({ guests: sc.activeLayout.dienstId });
        const known = new Set(sc.baseMembers.map(m => m.id));
        // Sänger-Rolle des Termins (Additional singers, z. B. „Tenor") schlägt die Profil-Stimme — auch bei Chormitgliedern
        const voices = d.voices || {};
        // Stimme nur für diesen Plan (layout.voiceOverrides { userId: "Tenor 2" }, 18.11.2026) schlägt alles andere
        const ov = sc.activeLayout.voiceOverrides || {};
        Object.keys(ov).forEach(k => { if (ov[k]) voices[k] = ov[k]; });
        const base = sc.baseMembers.map(m => voices[m.id] ? { ...m, voice: voices[m.id], mainVoice: mainVoiceOf(voices[m.id]) } : m);
        const guests = (d.guests || []).filter(g => !known.has(g.id)).map(g => ({
            id: g.id, memberId: null, userId: g.id, firstName: g.first, lastName: g.last,
            name: `${g.first} ${g.last}`.trim(), voice: g.voice ? g.voice.replace(/\s*\(.*\)$/, '') : '', mainVoice: mainVoiceOf(g.voice),
            isSL: false, isGuest: true, role: g.role || '',
            fromAttendance: g.source === 'attendance', replaces: g.replaces || ''   // Vertretung aus Services → Anwesenheit
        }));
        // Instrumentalisten des Termins (19.12.2026): eigene Gruppe, auf Plätze ziehbar; Badge = Instrument
        const guestIds = new Set(guests.map(g => g.id));
        const instr = (d.instruments || []).filter(i => !known.has(i.id) && !guestIds.has(i.id)).reduce((acc, i) => {
            const have = acc.find(x => x.id === i.id);   // eine Person auf zwei Plätzen → ein Eintrag, beide Instrumente
            if (have) { have.voice += ` / ${i.role}`; return acc; }
            acc.push({ id: i.id, memberId: null, userId: i.id, firstName: i.first, lastName: i.last, name: `${i.first} ${i.last}`.trim(),
                voice: i.role, mainVoice: null, isSL: false, isInstr: true, role: i.role, unconfirmed: i.status !== 'confirmed' });
            return acc;
        }, []);
        sc.members = [...base, ...guests, ...instr];
        // Wer im Plan sitzt, aber zu diesem Termin nicht gemeldet ist (z. B. Aushilfe aus dem Sonntagsplan kopiert und für die Probe
        // ausgegraut, 18.11.2026): Name aus dem Substitute-Pool, damit der Platz nicht als leer erscheint
        const have = new Set(sc.members.map(m => m.id));
        const missing = [...new Set(sc.activeLayout.seats.map(st => Number(st.memberId)).filter(id => id && !have.has(id)))];
        if (missing.length) {
            if (!sc.pool) sc.pool = (await seatingApi({ pool: 1 })).pool || [];
            const ov = sc.activeLayout.voiceOverrides || {};
            sc.pool.filter(p => missing.includes(p.id)).forEach(p => {
                const v = ov[p.id] || (p.voice ? p.voice.replace(/\s*\(.*\)$/, '') : '');
                sc.members.push({ id: p.id, memberId: null, userId: p.id, firstName: p.first, lastName: p.last,
                    name: `${p.first} ${p.last}`.trim(), voice: v, mainVoice: mainVoiceOf(v), isSL: false, isGuest: true, role: '' });
            });
        }
    } catch (e) { logger.warn('SeatingChart: substitutes not loaded', e); }
}

async function loadSeatingData() {
    let data = null;
    try {
        const res = await fetch(`${SEATING_ENDPOINT}?choirId=${encodeURIComponent(sc.choirId)}`, {
            credentials: 'include'
        });
        if (res.ok) {
            const json = await res.json();
            data = json.data || null;
        }
        // 404 = no seating chart yet, that's fine
    } catch (err) {
        logger.warn('SeatingChart: load failed, starting fresh', err);
    }

    if (!data || !data.layouts || data.layouts.length === 0) {
        data = {
            layouts: [{
                id: `layout-${Date.now()}`,
                name: 'Default',
                seats: []
            }],
            activeLayoutId: null
        };
        data.activeLayoutId = data.layouts[0].id;
    }

    sc.data = data;
    sc.activeLayout = data.layouts.find(l => l.id === data.activeLayoutId) || data.layouts[0];
    sc.data.activeLayoutId = sc.activeLayout.id;
}

async function saveToServer() {
    if (sc.destroyed) return;
    try {
        const res = await fetch(SEATING_ENDPOINT, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify({
                choirId: sc.choirId,
                data: sc.data
            })
        });
        if (!res.ok) {
            const err = await res.json().catch(() => ({}));
            throw new Error(err.error || 'Save failed');
        }
        if (isPlan(sc.activeLayout)) syncCardsPdfSoon();
    } catch (err) {
        logger.error('SeatingChart: save failed', err);
        notify.error('Failed to save seating chart');
    }
}

// ============================================================
// RENDER
// ============================================================

function renderUI() {
    const content = $('#choirContent');
    if (!content || sc.destroyed) return;

    // Load CSS — mit App-Version, sonst bleibt nach einem Update die alte Datei im Browser-Cache
    // (14.10.2026: der Plan-Dialog hing deshalb ungestylt unter der Seite)
    const cssHref = '/modules/Choir/SeatingChart.css?v=' + (document.querySelector('meta[name="app-version"]')?.content || '');
    const cssLink = document.querySelector('link[href*="SeatingChart.css"]');
    if (!cssLink || cssLink.getAttribute('href') !== cssHref) {
        cssLink?.remove();
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = cssHref;
        document.head.appendChild(link);
    }

    const assignedIds = new Set(sc.activeLayout.seats.filter(s => s.memberId).map(s => s.memberId));
    const absent = planAbsent();
    const unassignedMembers = sc.members.filter(m => !assignedIds.has(m.id) && !absent.has(m.id) && !m.isGuest && !m.isInstr);

    // Group unassigned by voice
    const voiceGroups = { Soprano: [], Alto: [], Tenor: [], Bass: [], Other: [] };
    unassignedMembers.forEach(m => {
        const key = m.mainVoice || 'Other';
        (voiceGroups[key] || voiceGroups.Other).push(m);
    });

    const opt = l => `<option value="${l.id}" ${l.id === sc.activeLayout.id ? 'selected' : ''}>${escapeHtml(l.name)}</option>`;
    // Vergangene Pläne stehen im Archiv, nicht im Dropdown — außer dem gerade geöffneten
    const plans = sc.data.layouts.filter(l => isPlan(l) && !isArchived(l)).sort((a, b) => String(a.date).localeCompare(String(b.date)));
    const archivedCount = sc.data.layouts.filter(isArchived).length;
    const layoutOptions = sc.data.layouts.filter(l => !isPlan(l)).map(opt).join('')
        + (plans.length ? `<optgroup label="Weekly plans">${plans.map(opt).join('')}</optgroup>` : '')
        + (isArchived(sc.activeLayout) ? `<optgroup label="Archive">${opt(sc.activeLayout)}</optgroup>` : '');
    const plan = isPlan(sc.activeLayout) ? sc.activeLayout : null;
    const archived = isArchived(plan);
    const baseName = plan ? (sc.data.layouts.find(l => l.id === plan.baseLayoutId)?.name || '') : '';

    content.innerHTML = `
        <div class="sc-container">
            <div class="sc-header">
                <h2>Seating Chart: ${escapeHtml(sc.choir.Name || '')}</h2>
                <div class="sc-header-actions">
                    <select class="sc-layout-select" id="scLayoutSelect">${layoutOptions}</select>
                    <button class="sc-btn sc-btn-plan" id="scAddPlan" title="Copy a standard layout for one Mass or rehearsal and adjust it for who is there">+ Plan for date</button>
                    ${archivedCount ? `<button class="sc-btn" id="scArchive" title="Plans of past dates: who sat where and who was absent">🗄 Archive (${archivedCount})</button>` : ''}
                    <button class="sc-btn" id="scAddLayout" title="New layout">+ New</button>
                    <button class="sc-btn" id="scRenameLayout" title="Rename layout">Rename</button>
                    <button class="sc-btn" id="scDeleteLayout" title="Delete layout">Delete</button>
                    <button class="sc-btn" id="scExportPdf" title="Export PDF">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
                            <polyline points="14 2 14 8 20 8"></polyline>
                        </svg>
                        PDF
                    </button>
                    <button class="sc-btn" id="scSendPrint" title="Send this seating plan as a print job to the assistant's to-do list">🖨 Send to print</button>
                    <button class="sc-btn sc-btn-close" id="scClose" title="Close seating chart">&times; Close</button>
                </div>
            </div>
            <div class="sc-toolbar" id="scToolbar">
                <button class="sc-btn" id="scEditMode" title="Toggle edit mode: add, move & delete seats">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path>
                        <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path>
                    </svg>
                    Edit
                </button>
                <div class="sc-edit-tools" id="scEditTools" style="display:none">
                    <div class="sc-toolbar-sep"></div>
                    <button class="sc-btn" id="scAlign" title="Align selected seats in a row with equal spacing">Align</button>
                    <button class="sc-btn" id="scDeleteSeats" title="Delete selected seats">Delete</button>
                    <div class="sc-toolbar-sep"></div>
                    <button class="sc-btn" id="scSemicircle" title="Place seats in rows of a semicircle around a grand piano">Semicircle</button>
                    <button class="sc-btn" id="scAddPiano" title="Add the grand piano (or select it if it is already there)">+ Grand Piano</button>
                </div>
                <span class="sc-selection-info" id="scSelectionInfo"></span>
            </div>
            ${plan ? `<div class="sc-plan-bar${archived ? ' sc-plan-bar-archived' : ''}">
                <span class="sc-plan-title">${archived ? '🗄' : '🗓'} ${escapeHtml(plan.name)}${archived ? ' <span class="sc-plan-archived-tag">Archived</span>' : ''}</span>
                <span class="sc-plan-info" id="scPlanInfo">${planInfoText()}</span>
                <span class="sc-plan-hint">Click ✕ on a name: absent, the seat is free · drag names or substitutes onto free seats${baseName ? ` · based on “${escapeHtml(baseName)}”` : ''}</span>
                <button class="sc-btn sc-btn-primary" id="scCloseGaps" title="Move everyone in each row together towards the middle, keeping the order">Close gaps</button>
            </div>` : ''}
            <div class="sc-body">
                <div class="sc-canvas-wrap">
                    <div class="sc-canvas" id="scCanvas"></div>
                </div>
                <div class="sc-sidebar">
                    <div class="sc-sidebar-header">
                        <h3>Members</h3>
                        <span>Unassigned: ${unassignedMembers.length} / ${sc.members.filter(m => !m.isInstr).length}</span>
                    </div>
                    <div class="sc-sidebar-body" id="scSidebarBody">
                        ${plan ? renderGuestGroup() : ''}
                        ${renderSidebarGroups(voiceGroups)}
                        ${plan ? renderInstrGroup() : ''}
                        ${plan ? renderAbsentGroup() : ''}
                    </div>
                </div>
            </div>
        </div>
    `;

    renderSeats();
    attachListeners();
    updateSelectionInfo();
}

function renderSidebarGroups(voiceGroups) {
    const order = ['Soprano', 'Alto', 'Tenor', 'Bass', 'Other'];
    const colors = { ...sc.voiceColors, Other: '#64748b' };

    return order.map(voice => {
        const members = voiceGroups[voice] || [];
        if (voice === 'Other' && members.length === 0) return '';

        const isCollapsed = sc.collapsedVoices[voice] || false;

        return `
            <div class="sc-voice-group" data-voice="${voice}">
                <div class="sc-voice-group-header" data-toggle-voice="${voice}">
                    <span class="sc-voice-group-toggle ${isCollapsed ? 'collapsed' : ''}">&#9660;</span>
                    <span class="sc-voice-group-name" style="color: ${colors[voice] || '#64748b'}">${voice}</span>
                    <span class="sc-voice-group-count">${members.length}</span>
                </div>
                <div class="sc-voice-group-members ${isCollapsed ? 'collapsed' : ''}">
                    ${members.map(m => `
                        <div class="sc-member-item" draggable="true" data-member-id="${m.id}">
                            <span class="sc-member-dot" style="background: ${colors[m.mainVoice] || colors.Other}"></span>
                            <span>${escapeHtml(m.name)}</span>
                            ${m.voice ? `<span class="sc-member-voice">${escapeHtml(m.voice)}</span>` : ''}
                            ${m.isSL ? '<span class="sc-member-sl">&#9733;</span>' : ''}
                        </div>
                    `).join('')}
                </div>
            </div>
        `;
    }).join('');
}

/** Wochenplan: Substitutes/Zusatzmusiker des Termins (ServiceMusicians) — ziehbar; „+ Add substitute" trägt in Services ein */
function renderGuestGroup() {
    const guests = sc.members.filter(m => m.isGuest);
    const colors = { ...sc.voiceColors, Other: '#64748b' };
    return `<div class="sc-voice-group sc-guest-group" id="scGuestGroup">
        <div class="sc-voice-group-header"><span class="sc-voice-group-name">Substitutes this time</span>
            <span class="sc-voice-group-count">${guests.length}</span></div>
        <div class="sc-voice-group-members">
            ${guests.map(m => `<div class="sc-member-item sc-guest-item" draggable="true" data-member-id="${m.id}" title="Drag onto a seat">
                <span class="sc-member-dot" style="background:${colors[m.mainVoice] || colors.Other}"></span><span>${escapeHtml(m.name)}</span>
                ${m.voice || m.role ? `<span class="sc-member-voice">${escapeHtml(m.voice || m.role)}</span>` : ''}
                ${m.replaces ? `<span class="sc-member-voice" title="Entered as a replacement in Services → attendance">for ${escapeHtml(m.replaces)}</span>` : ''}
                ${m.fromAttendance ? '' : `<button type="button" class="sc-guest-remove" data-guest-remove="${m.id}" title="Remove ${escapeHtml(m.name)} from this ${escapeHtml((sc.activeLayout.kind || 'service').toLowerCase())} (also in Services)">×</button>`}
            </div>`).join('')}
            <div class="sc-guest-add">
                <input type="search" id="scGuestSearch" placeholder="+ Add substitute…" autocomplete="off" aria-label="Add a substitute to this date">
                <div class="sc-guest-results" id="scGuestResults" hidden></div>
            </div>
        </div></div>`;
}

/** Wochenplan: Instrumentalisten des Termins (Services → Ensemble, EnsembleSeats instrumental) — ziehbar wie Substitutes (19.12.2026) */
function renderInstrGroup() {
    const instr = sc.members.filter(m => m.isInstr);
    if (!instr.length) return '';
    return `<div class="sc-voice-group sc-instr-group" id="scInstrGroup">
        <div class="sc-voice-group-header"><span class="sc-voice-group-name">Instrumentalists this time</span>
            <span class="sc-voice-group-count">${instr.length}</span></div>
        <div class="sc-voice-group-members">
            ${instr.map(m => `<div class="sc-member-item sc-instr-item" draggable="true" data-member-id="${m.id}" title="Drag onto a seat">
                <span class="sc-member-dot" style="background:#64748b"></span><span>${escapeHtml(m.name)}</span>
                <span class="sc-member-voice">${escapeHtml(m.voice)}</span>
                ${m.unconfirmed ? '<span class="sc-member-voice" title="Not confirmed yet in Services → Ensemble">not confirmed</span>' : ''}
            </div>`).join('')}
        </div></div>`;
}

/** Substitute für diesen Termin eintragen/austragen — dieselbe Funktion wie Services → Anwesenheit („Additional musicians"). */
async function guestRequest(action, userId) {
    const res = await fetch('/api/timesheets.php', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },   // CSRF-Token setzt der globale Fetch-Interceptor
        body: JSON.stringify({ action, serviceId: Number(sc.activeLayout.dienstId), userId, role: '' })
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok || d.success === false) throw new Error(d.error || `HTTP ${res.status}`);
}

async function renderGuestResults() {
    const box = $('#scGuestResults'), inp = $('#scGuestSearch');
    if (!box || !inp) return;
    const q = inp.value.trim().toLowerCase();
    if (!q) { box.hidden = true; return; }
    if (!sc.pool) {
        try { sc.pool = (await seatingApi({ pool: 1 })).pool || []; } catch (e) { notify.error('Could not load substitutes'); return; }
    }
    const taken = new Set(sc.members.map(m => m.id));
    const words = q.split(/\s+/);
    const hits = sc.pool.filter(p => !taken.has(p.id) && words.every(w => `${p.first} ${p.last} ${p.voice} ${p.notes}`.toLowerCase().includes(w))).slice(0, 8);
    box.innerHTML = hits.length ? hits.map(p => `<button type="button" class="sc-guest-hit" data-guest-add="${p.id}">
        <strong>${escapeHtml(p.first)} ${escapeHtml(p.last)}</strong><small>${escapeHtml([p.voice, p.notes].filter(Boolean).join(' · '))}</small></button>`).join('')
        : '<div class="sc-guest-none">No substitute found</div>';
    box.hidden = false;
}

/** Wochenplan: wer fehlt (Abwesenheiten des Termins + von Hand), mit „↺" zurückholen */
function renderAbsentGroup() {
    const absent = sc.members.filter(m => planAbsent().has(m.id));
    return `<div class="sc-voice-group sc-absent-group" id="scAbsentGroup">
        <div class="sc-voice-group-header"><span class="sc-voice-group-name">Absent this time</span>
            <span class="sc-voice-group-count">${absent.length}</span></div>
        <div class="sc-voice-group-members">
            ${absent.length ? absent.map(m => `<div class="sc-member-item sc-absent-item" draggable="true" data-member-id="${m.id}" title="Drag onto a seat if they come after all">
                <span class="sc-member-dot" style="background:#cbd5e1"></span><span>${escapeHtml(m.name)}</span>
                ${(sc.activeLayout.absentFromRequests || []).includes(m.id) ? '<span class="sc-member-voice" title="From the absence requests">request</span>' : ''}
                <button type="button" class="sc-absent-restore" data-restore="${m.id}" title="Back in — puts them on their seat again, or in the list to drag in">↺</button>
            </div>`).join('') : '<div class="sc-absent-none">Nobody — everyone is there.</div>'}
        </div></div>`;
}

/** Platz auf dem Raster anlegen — geteilt von Klick (Edit-Modus), Kontextmenue
 *  und dem Ablegen eines Namens auf freier Flaeche. Koordinaten sind Fenster-
 *  Koordinaten (clientX/clientY). */
function addSeatAt(clientX, clientY, memberId = null) {
    const canvas = $('#scCanvas');
    if (!canvas) return null;
    const pt = canvasPoint(canvas, clientX, clientY);
    const x = Math.round((pt.x - sc.offset.x - SEAT_W / 2) / 20) * 20;
    const y = Math.round((pt.y - sc.offset.y - SEAT_H / 2) / 20) * 20;
    const seat = {
        id: `seat-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        x: Math.max(0, x),
        y: Math.max(0, y),
        memberId: memberId ?? null
    };
    sc.activeLayout.seats.push(seat);
    return seat;
}

function contentBounds() {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    sc.activeLayout.seats.forEach(s => {
        minX = Math.min(minX, s.x); minY = Math.min(minY, s.y);
        maxX = Math.max(maxX, s.x + SEAT_W); maxY = Math.max(maxY, s.y + SEAT_H);
    });
    layoutFixtures().forEach(f => {
        const b = fixtureBox(f);
        minX = Math.min(minX, b.minX); minY = Math.min(minY, b.minY);
        maxX = Math.max(maxX, b.maxX); maxY = Math.max(maxY, b.maxY);
    });
    return minX === Infinity ? null : { minX, minY, maxX, maxY };
}

/**
 * Instrument in der Nähe der Plätze halten (höchstens FIXTURE_REACH px daneben), sonst rutscht es aus
 * der sichtbaren Fläche und lässt sich nicht mehr anklicken. Ohne Plätze keine Grenze außer 0.
 */
const FIXTURE_REACH = 240;
function clampFixture(f) {
    const def = FIXTURE_TYPES[f.type] || FIXTURE_TYPES.piano;
    const seats = sc.activeLayout.seats;
    // Begrenzt wird das umschließende Rechteck der gedrehten Form, nicht das ungedrehte Kästchen
    const b = fixtureBox(f);
    const hw = (b.maxX - b.minX) / 2, hh = (b.maxY - b.minY) / 2;
    let cx = Math.max(hw, b.cx), cy = Math.max(hh, b.cy);
    if (seats.length) {
        const minX = Math.min(...seats.map(s => s.x)), maxX = Math.max(...seats.map(s => s.x + SEAT_W));
        const minY = Math.min(...seats.map(s => s.y)), maxY = Math.max(...seats.map(s => s.y + SEAT_H));
        cx = Math.min(Math.max(cx, minX - FIXTURE_REACH + hw), maxX + FIXTURE_REACH - hw);
        cy = Math.min(Math.max(cy, minY - FIXTURE_REACH + hh), maxY + FIXTURE_REACH - hh);
        cx = Math.max(hw, cx); cy = Math.max(hh, cy);
    }
    const x = Math.round(cx - def.w / 2), y = Math.round(cy - def.h / 2);
    const moved = x !== f.x || y !== f.y;
    f.x = x; f.y = y;
    return moved;
}

function computeCenterOffset(canvas) {
    const b = contentBounds();
    if (!b) return { x: 0, y: 0 };
    const PAD = 20;
    const x = Math.max(PAD - b.minX, Math.round((canvas.clientWidth - (b.maxX - b.minX)) / 2 - b.minX));
    const y = Math.max(PAD - b.minY, Math.round((canvas.clientHeight - (b.maxY - b.minY)) / 2 - b.minY));
    return { x, y };
}

function renderFixtures(canvas) {
    canvas.querySelectorAll('.sc-fixture').forEach(el => el.remove());
    layoutFixtures().forEach(f => {
        const def = FIXTURE_TYPES[f.type] || FIXTURE_TYPES.piano;
        const el = document.createElement('div');
        el.className = `sc-fixture ${f.type} ${sc.editMode ? 'edit-mode' : ''} ${sc.selectedFixture === f.id ? 'selected' : ''}`;
        el.dataset.fixtureId = f.id;
        el.style.left = `${f.x + sc.offset.x}px`;
        el.style.top = `${f.y + sc.offset.y}px`;
        el.style.width = `${def.w}px`;
        el.style.height = `${def.h}px`;
        el.style.transform = `rotate(${fixtureRotation(f)}deg)`;
        el.title = f.label || def.label;
        el.innerHTML = fixtureSvg(f.type, f.label || def.label) +
            `<div class="sc-fixture-rotate" data-fixture-id="${f.id}" title="Drag to rotate (R / Shift+R: 15° steps)">&#8635;</div>` +
            (sc.editMode ? `<button class="sc-fixture-remove" data-fixture-id="${f.id}" title="Remove">&times;</button>` : '');
        canvas.appendChild(el);
    });
}

function addFixture(type, x, y) {
    const def = FIXTURE_TYPES[type] || FIXTURE_TYPES.piano;
    const f = { id: `fx-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, type, x: snap(x), y: snap(y) };
    layoutFixtures().push(f);
    return f;
}

/* Fluegel unten in der Mitte, davor Bogenreihen mit steigender Platzzahl —
 * wie der Stuhlplan im Probenraum (Event Request Form). Die Radien werden so
 * gewaehlt, dass sich die Platz-Kaestchen auf dem Bogen nicht ueberlappen. */
async function applySemicirclePreset() {
    const input = prompt('Seats per row, front to back (e.g. 8,10,12):', '8,10,12');
    if (input === null) return;
    const rows = input.split(/[,\s]+/).map(v => parseInt(v, 10)).filter(n => n > 0);
    if (rows.length === 0) { notify.warning('Enter at least one row'); return; }

    const existing = sc.activeLayout.seats.length;
    if (existing > 0) {
        if (!await confirm({
            message: `Replace the ${existing} existing seat${existing > 1 ? 's' : ''} of "${sc.activeLayout.name}"?`,
            confirmText: 'Replace',
            danger: true
        })) return;
    }

    const SPAN = 110 * Math.PI / 180;  // Oeffnungswinkel des Halbkreises
    const MIN_CHORD = SEAT_W + 14;      // Abstand benachbarter Plaetze
    const ROW_GAP = 100;                // Abstand der Reihen
    const radii = [];
    rows.forEach((n, i) => {
        let r = n > 1 ? MIN_CHORD * (n - 1) / SPAN : 200;
        if (i > 0) r = Math.max(r, radii[i - 1] + ROW_GAP);
        radii.push(Math.ceil(r / GRID) * GRID);
    });
    const outer = radii[radii.length - 1];
    const cx = snap(outer * Math.sin(SPAN / 2) + SEAT_W / 2 + GRID);
    const cy = snap(outer + SEAT_H / 2 + GRID);

    const seats = [];
    rows.forEach((n, i) => {
        const r = radii[i];
        for (let k = 0; k < n; k++) {
            const th = n > 1 ? -SPAN / 2 + SPAN * k / (n - 1) : 0;
            seats.push({
                id: `seat-${Date.now()}-${i}${k}-${Math.random().toString(36).slice(2, 5)}`,
                x: snapFine(cx + r * Math.sin(th) - SEAT_W / 2),
                y: snapFine(cy - r * Math.cos(th) - SEAT_H / 2),
                row: i,
                memberId: null
            });
        }
    });
    sc.activeLayout.seats = seats;
    sc.selectedSeats.clear();

    // Fluegel in die Mitte unter die vorderste Reihe, Klaviatur zum Chor
    const def = FIXTURE_TYPES['grand-piano'];
    const fixtures = layoutFixtures().filter(f => f.type !== 'grand-piano');
    const innerBottom = cy - radii[0] * Math.cos(SPAN / 2 - SPAN / Math.max(rows[0] - 1, 1)) + SEAT_H / 2;
    fixtures.push({ id: `fx-${Date.now()}-gp`, type: 'grand-piano', x: snap(cx - def.w / 2), y: snap(innerBottom + 30) });
    sc.activeLayout.fixtures = fixtures;

    renderSeats();
    updateSelectionInfo();
    autoSave();
    notify.success(`${seats.length} seats placed in ${rows.length} row${rows.length > 1 ? 's' : ''}`);
}

/** Instrument markieren (Rahmen), Platz-Auswahl aufheben; Pfeiltasten verschieben es dann. */
function selectFixture(id) {
    sc.selectedFixture = id;
    if (sc.selectedSeats.size) { sc.selectedSeats.clear(); updateSelectionInfo(); }
    $('#scCanvas')?.querySelectorAll('.sc-fixture').forEach(el => el.classList.toggle('selected', el.dataset.fixtureId === id));
    $('#scCanvas')?.querySelectorAll('.sc-seat.selected').forEach(el => el.classList.remove('selected'));
}

function addPianoDefault() {
    const existing = layoutFixtures().find(f => f.type === 'grand-piano');
    if (existing) {
        // Ein Flügel reicht — den vorhandenen markieren und zeigen statt einen zweiten anzulegen
        selectFixture(existing.id);
        $('#scCanvas')?.querySelector(`[data-fixture-id="${existing.id}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
        notify.info('The grand piano is selected — drag it, move it with the arrow keys or rotate it with R');
        return;
    }
    const seats = sc.activeLayout.seats;
    const def = FIXTURE_TYPES['grand-piano'];
    let x = 100, y = 100;
    if (seats.length) {
        const minX = Math.min(...seats.map(s => s.x));
        const maxX = Math.max(...seats.map(s => s.x + SEAT_W));
        const maxY = Math.max(...seats.map(s => s.y + SEAT_H));
        x = (minX + maxX) / 2 - def.w / 2;
        y = maxY + 40;
    }
    const f = addFixture('grand-piano', x, y);
    sc.selectedFixture = f.id;
    renderSeats();
    autoSave();
}

function renderSeats() {
    const canvas = $('#scCanvas');
    if (!canvas || sc.destroyed) return;

    // Clear existing seats (but not selection rect)
    canvas.querySelectorAll('.sc-seat').forEach(el => el.remove());

    const assignedIds = new Set(sc.activeLayout.seats.filter(s => s.memberId).map(s => s.memberId));
    const colors = { ...sc.voiceColors, default: '#94a3b8' };

    // In der Ansicht wird die Anordnung mittig gesetzt; im Edit-Modus bleibt der
    // Versatz eingefroren, sonst wandert beim Verschieben alles mit.
    // Aus dem Bild gerutschte Instrumente (ältere Stände) zurückholen, bevor zentriert wird
    if (layoutFixtures().map(clampFixture).some(Boolean)) autoSave();
    if (!sc.editMode) sc.offset = computeCenterOffset(canvas);

    const absent = planAbsent();
    const plan = isPlan(sc.activeLayout);
    sc.activeLayout.seats.forEach(seat => {
        const member = seat.memberId ? sc.members.find(m => m.id === seat.memberId) : null;
        const isAbsent = !!member && absent.has(member.id);
        const color = member && !isAbsent ? (colors[member.mainVoice] || colors.default) : null;
        const isSelected = sc.selectedSeats.has(seat.id);

        const el = document.createElement('div');
        el.className = `sc-seat ${member ? '' : 'empty'} ${isAbsent ? 'absent' : ''} ${member?.isGuest ? 'guest' : ''} ${member?.isInstr ? 'instr' : ''} ${isSelected ? 'selected' : ''} ${sc.editMode ? 'edit-mode' : ''}`;
        el.dataset.seatId = seat.id;
        el.style.left = `${seat.x + sc.offset.x}px`;
        el.style.top = `${seat.y + sc.offset.y}px`;

        if (color) {
            el.style.borderColor = color;
            el.style.borderLeftWidth = '4px';
        }

        // In normal mode, seats with members are draggable (to reassign)
        if (!sc.editMode && member && !isAbsent) {
            el.draggable = true;
            el.dataset.memberId = String(member.id);
        }

        if (member) {
            el.innerHTML = `
                <span class="sc-seat-first">${escapeHtml(member.firstName)}</span>
                <span class="sc-seat-last">${escapeHtml(member.lastName)}</span>
                <span class="sc-seat-voice" style="background: ${color}">${escapeHtml(member.voice || member.mainVoice || '')}</span>
                ${member.isSL ? '<span class="sc-seat-sl">&#9733;</span>' : ''}
                ${sc.editMode ? `<button class="sc-seat-remove" data-seat-id="${seat.id}" title="Remove member">&times;</button>` : ''}
                ${member.isGuest ? '<span class="sc-seat-sub">SUB</span>' : ''}
                ${member.isInstr ? '<span class="sc-seat-sub sc-seat-instr">INSTR</span>' : ''}
                ${plan && !sc.editMode ? `<button class="sc-seat-absent" data-absent="${member.id}" title="${member.isGuest || member.isInstr ? 'Take off this seat' : isAbsent ? 'Back in' : 'Absent this time'}">${isAbsent ? '↺' : '&times;'}</button>` : ''}
            `;
            if (isAbsent) el.title = `${member.name} — absent this time`;
        } else {
            el.innerHTML = `
                <span class="sc-seat-empty-label">Empty</span>
                ${sc.editMode ? `<button class="sc-seat-remove" data-seat-id="${seat.id}" title="Delete seat">&times;</button>` : ''}
            `;
        }

        canvas.appendChild(el);
    });

    renderFixtures(canvas);

    // Hinweis, solange kein Platz existiert — sonst steht man vor einer leeren
    // Flaeche und weiss nicht, dass Plaetze erst angelegt werden muessen.
    canvas.querySelector('.sc-empty-hint')?.remove();
    if (sc.activeLayout.seats.length === 0) {
        const hint = document.createElement('div');
        hint.className = 'sc-empty-hint';
        hint.innerHTML = `
            <strong>No seats yet</strong>
            <span>Drag a name from the list on the right onto this area — a seat is created where you drop it.</span>
            <span>Or switch on <em>Edit</em> and click the area to place empty seats.</span>`;
        canvas.appendChild(hint);
    }

    // Update sidebar to show assigned state
    updateSidebar(assignedIds);
    const planInfo = $('#scPlanInfo');
    if (planInfo && isPlan(sc.activeLayout)) planInfo.textContent = planInfoText();
}

function updateSidebar(assignedIds) {
    if (!assignedIds) {
        assignedIds = new Set(sc.activeLayout.seats.filter(s => s.memberId).map(s => s.memberId));
    }

    const sidebarBody = $('#scSidebarBody');
    if (!sidebarBody) return;

    sidebarBody.querySelectorAll('.sc-member-item').forEach(item => {
        const memberId = Number(item.dataset.memberId);
        const isAssigned = assignedIds.has(memberId);
        item.style.display = isAssigned ? 'none' : '';
        item.draggable = !isAssigned;
    });

    // Update voice group counts and hide empty groups
    sidebarBody.querySelectorAll('.sc-voice-group').forEach(group => {
        const visible = group.querySelectorAll('.sc-member-item:not([style*="display: none"])').length;
        const countEl = group.querySelector('.sc-voice-group-count');
        if (countEl) countEl.textContent = visible;
        group.style.display = visible === 0 ? 'none' : '';
    });

    // Update count (nur heutige Mitglieder; im Wochenplan zählen Abwesende nicht als offen)
    const absentNow = planAbsent();
    // Instrumentalisten zählen nicht mit (19.12.2026) — die Zahl meint die Sänger
    const unassignedCount = sc.members.filter(m => !m.isInstr && !assignedIds.has(m.id) && !absentNow.has(m.id)).length;
    const headerSpan = sidebarBody.closest('.sc-sidebar')?.querySelector('.sc-sidebar-header span');
    if (headerSpan) {
        headerSpan.textContent = `Unassigned: ${unassignedCount} / ${sc.members.filter(m => !m.isInstr).length}`;
    }
}

function updateSelectionInfo() {
    const info = $('#scSelectionInfo');
    if (!info) return;
    const count = sc.selectedSeats.size;
    info.textContent = count > 0 ? `${count} selected` : '';
}

// ============================================================
// EVENT LISTENERS
// ============================================================

function attachListeners() {
    const canvas = $('#scCanvas');
    if (!canvas) return;

    // --- Header actions ---
    on('#scLayoutSelect', 'change', handleLayoutChange);
    on('#scAddLayout', 'click', handleAddLayout);
    on('#scRenameLayout', 'click', handleRenameLayout);
    on('#scDeleteLayout', 'click', handleDeleteLayout);
    on('#scExportPdf', 'click', () => handleExportPdf());
    on('#scSendPrint', 'click', () => handleExportPdf(true));
    on('#scAddPlan', 'click', () => openPlanDialog());
    on('#scArchive', 'click', openArchiveDialog);
    on('#scCloseGaps', 'click', closeGaps);
    $('#scSidebarBody')?.addEventListener('click', async (e) => {
        const b = e.target.closest('[data-restore]');
        if (b) setAbsent(Number(b.dataset.restore), false);
        const add = e.target.closest('[data-guest-add]');
        const rm = e.target.closest('[data-guest-remove]');
        if (!add && !rm) return;
        const uid = Number((add || rm).dataset.guestAdd || (add || rm).dataset.guestRemove);
        const who = add ? sc.pool?.find(p => p.id === uid) : sc.members.find(m => m.id === uid);
        const label = who ? `${who.first || who.firstName} ${who.last || who.lastName}` : 'Substitute';
        if (rm && !await confirm({ message: `Remove ${label} from this ${(sc.activeLayout.kind || 'service').toLowerCase()}? This also removes them in Services.`, confirmText: 'Remove', danger: true })) return;
        try {
            await guestRequest(add ? 'musician_save' : 'musician_remove', uid);
            if (rm) sc.activeLayout.seats.forEach(st => { if (st.memberId === uid) st.memberId = null; });
            await loadGuests();
            renderUI();
            autoSave();
            notify.success(add ? `${label} added to this ${(sc.activeLayout.kind || 'service').toLowerCase()} — drag onto a seat` : `${label} removed`);
            if (add) $('#scGuestSearch')?.focus();
        } catch (err) { notify.error(err.message); }
    });
    $('#scGuestSearch')?.addEventListener('input', debounce(renderGuestResults, 150));
    $('#scGuestSearch')?.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { e.stopPropagation(); e.target.value = ''; renderGuestResults(); }
        if (e.key === 'Enter') { e.preventDefault(); $('#scGuestResults [data-guest-add]')?.click(); }
    });
    on('#scClose', 'click', () => {
        document.dispatchEvent(new CustomEvent('seatingchart:close'));
    });

    // --- Toolbar ---
    on('#scEditMode', 'click', toggleEditMode);
    on('#scAlign', 'click', alignAndDistribute);
    on('#scSemicircle', 'click', applySemicirclePreset);
    on('#scAddPiano', 'click', addPianoDefault);
    on('#scDeleteSeats', 'click', deleteSelectedSeats);

    // --- Canvas: mouse drag (seat moving + selection rect) ---
    canvas.addEventListener('mousedown', handleCanvasMouseDown);
    canvas.addEventListener('click', handleCanvasClick);

    // Global mousemove/mouseup for dragging
    const onMouseMove = (e) => handleMouseMove(e);
    const onMouseUp = (e) => handleMouseUp(e);
    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
    _cleanupFns.push(() => {
        document.removeEventListener('mousemove', onMouseMove);
        document.removeEventListener('mouseup', onMouseUp);
    });

    // --- Canvas: context menu ---
    canvas.addEventListener('contextmenu', handleContextMenu);

    // Bei Groessenaenderung der Flaeche neu zentrieren (nur in der Ansicht) — greift auch,
    // wenn das Stylesheet erst nach dem ersten Rendern geladen ist und die Flaeche schrumpft.
    const onResize = debounce(() => { if (!sc.editMode && !sc.destroyed) renderSeats(); }, 100);
    if (typeof ResizeObserver !== 'undefined') {
        const ro = new ResizeObserver(onResize);
        ro.observe(canvas);
        _cleanupFns.push(() => ro.disconnect());
    } else {
        window.addEventListener('resize', onResize);
        _cleanupFns.push(() => window.removeEventListener('resize', onResize));
    }

    // --- Seat remove buttons (delegation) ---
    canvas.addEventListener('click', (e) => {
        const absentBtn = e.target.closest('.sc-seat-absent');
        if (absentBtn) {
            e.stopPropagation();
            const id = Number(absentBtn.dataset.absent);
            const who = sc.members.find(m => m.id === id);
            if (who?.isGuest || who?.isInstr) {
                sc.activeLayout.seats.forEach(st => { if (st.memberId === id) st.memberId = null; });
                renderSeats();
                autoSave();
                return;
            }
            setAbsent(id, !planAbsent().has(id));
            return;
        }
        const fxRemove = e.target.closest('.sc-fixture-remove');
        if (fxRemove) {
            e.stopPropagation();
            sc.activeLayout.fixtures = layoutFixtures().filter(f => f.id !== fxRemove.dataset.fixtureId);
            renderSeats();
            autoSave();
            return;
        }
        const removeBtn = e.target.closest('.sc-seat-remove');
        if (removeBtn) {
            e.stopPropagation();
            const seatId = removeBtn.dataset.seatId;
            const seat = sc.activeLayout.seats.find(s => s.id === seatId);
            if (seat) {
                if (seat.memberId) {
                    // Remove member from seat
                    seat.memberId = null;
                } else {
                    // Delete seat entirely
                    sc.activeLayout.seats = sc.activeLayout.seats.filter(s => s.id !== seatId);
                    sc.selectedSeats.delete(seatId);
                }
                renderSeats();
                updateSelectionInfo();
                autoSave();
            }
        }
    });

    // --- Sidebar: voice group toggles ---
    $$('.sc-voice-group-header').forEach(header => {
        header.addEventListener('click', () => {
            const voice = header.dataset.toggleVoice;
            sc.collapsedVoices[voice] = !sc.collapsedVoices[voice];
            const toggle = header.querySelector('.sc-voice-group-toggle');
            const members = header.nextElementSibling;
            toggle?.classList.toggle('collapsed', sc.collapsedVoices[voice]);
            members?.classList.toggle('collapsed', sc.collapsedVoices[voice]);
        });
    });

    // --- Doppelklick auf ein besetztes Platz-Kästchen oder einen Namen in der Liste öffnet
    //     das Mitglieder-Fenster (Choir.js hört auf seatingchart:openmember; ChoirMembers-ID) ---
    const openMember = (userId) => {
        const member = sc.members.find(m => String(m.id) === String(userId));
        if (member?.memberId) document.dispatchEvent(new CustomEvent('seatingchart:openmember', { detail: { memberId: member.memberId } }));
    };
    canvas.addEventListener('dblclick', (e) => {
        const seatEl = e.target.closest('.sc-seat');
        const seat = seatEl ? sc.activeLayout.seats.find(s => s.id === seatEl.dataset.seatId) : null;
        if (seat?.memberId) { e.preventDefault(); openMember(seat.memberId); }
    });
    $('#scSidebarBody')?.addEventListener('dblclick', (e) => {
        const item = e.target.closest('.sc-member-item');
        if (item) { e.preventDefault(); openMember(item.dataset.memberId); }
    });

    // --- Sidebar: HTML5 Drag & Drop for member items ---
    $$('.sc-member-item').forEach(item => {
        item.addEventListener('dragstart', (e) => {
            if (item.classList.contains('assigned')) {
                e.preventDefault();
                return;
            }
            e.dataTransfer.setData('text/plain', item.dataset.memberId);
            e.dataTransfer.effectAllowed = 'move';
        });
    });

    // --- Seat-to-seat DnD: drag member from one seat to another ---
    canvas.addEventListener('dragstart', (e) => {
        if (sc.editMode) return; // In edit mode, seats are moved via mousedown
        const seatEl = e.target.closest('.sc-seat');
        if (seatEl && seatEl.dataset.memberId) {
            e.dataTransfer.setData('text/plain', seatEl.dataset.memberId);
            e.dataTransfer.effectAllowed = 'move';
            seatEl.classList.add('dragging');
        }
    });

    canvas.addEventListener('dragend', (e) => {
        canvas.querySelectorAll('.sc-seat.dragging').forEach(el => el.classList.remove('dragging'));
    });

    // Canvas drop zone
    canvas.addEventListener('dragover', (e) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';

        // Highlight seat under cursor
        const seatEl = e.target.closest('.sc-seat');
        canvas.querySelectorAll('.sc-seat.drag-over').forEach(el => el.classList.remove('drag-over'));
        if (seatEl) seatEl.classList.add('drag-over');
    });

    canvas.addEventListener('dragleave', (e) => {
        const seatEl = e.target.closest('.sc-seat');
        if (seatEl) seatEl.classList.remove('drag-over');
    });

    canvas.addEventListener('drop', (e) => {
        e.preventDefault();
        canvas.querySelectorAll('.sc-seat.drag-over').forEach(el => el.classList.remove('drag-over'));

        const memberId = Number(e.dataTransfer.getData('text/plain'));
        if (!memberId) return;

        const seatEl = e.target.closest('.sc-seat');
        if (seatEl) {
            const seatId = seatEl.dataset.seatId;
            const seat = sc.activeLayout.seats.find(s => s.id === seatId);
            if (seat) {
                // Remove member from any other seat first
                sc.activeLayout.seats.forEach(s => {
                    if (s.memberId === memberId) s.memberId = null;
                });
                seat.memberId = memberId;
                if (isPlan(sc.activeLayout) && planAbsent().has(memberId)) { setAbsent(memberId, false, { keepSeats: true }); return; }
                renderSeats();
                autoSave();
            }
            return;
        }

        // Auf freier Flaeche abgelegt: Platz an dieser Stelle anlegen und den
        // Namen hineinsetzen. Vorher ging das nur auf bereits vorhandene Plaetze —
        // bei einem leeren Plan war damit gar kein Zuweisen moeglich. Ein Name, der
        // schon auf einem Platz sitzt, wird dabei verschoben (alter Platz bleibt leer).
        const dragged = sc.members.find(m => m.id === memberId);
        if (!dragged) return;
        sc.activeLayout.seats.forEach(s => { if (s.memberId === memberId) s.memberId = null; });
        addSeatAt(e.clientX, e.clientY, memberId);
        renderSeats();
        autoSave();
    });

    // --- Keyboard shortcuts ---
    const onKeyDown = (e) => handleKeyDown(e);
    document.addEventListener('keydown', onKeyDown);
    _cleanupFns.push(() => document.removeEventListener('keydown', onKeyDown));

    // --- Click outside to close context menu ---
    const onDocClick = () => {
        document.querySelector('.sc-context-menu')?.remove();
    };
    document.addEventListener('click', onDocClick);
    _cleanupFns.push(() => document.removeEventListener('click', onDocClick));
}

function on(selector, event, handler) {
    const el = typeof selector === 'string' ? $(selector) : selector;
    if (el) el.addEventListener(event, handler);
}

// ============================================================
// SEAT DRAGGING (mousedown/mousemove/mouseup)
// ============================================================

let _drag = null; // { type: 'seat'|'select', ... }

/**
 * Bildschirm-Pixel je Canvas-Pixel. Unter dem UI-Zoom (85 %, styles/ui-zoom.css) liefern Mausereignisse
 * und getBoundingClientRect je nach Browser gezoomte Werte, style.left/top aber Canvas-Pixel; ohne
 * Umrechnung folgen Plätze und Instrumente der Maus nicht. offsetWidth ist immer ungezoomt.
 */
function canvasScale(canvas) {
    const w = canvas?.offsetWidth;
    const r = canvas?.getBoundingClientRect();
    return w && r?.width ? r.width / w : 1;
}

/** Mausposition → Koordinaten im (gescrollten) Canvas, ohne sc.offset. */
function canvasPoint(canvas, clientX, clientY) {
    const r = canvas.getBoundingClientRect();
    const k = canvasScale(canvas);
    return { x: (clientX - r.left) / k + canvas.scrollLeft, y: (clientY - r.top) / k + canvas.scrollTop };
}
let _didDrag = false; // Prevents click handler from clearing selection after drag

function handleCanvasMouseDown(e) {
    if (e.button !== 0) return; // Left click only

    const canvas = $('#scCanvas');
    const seatEl = e.target.closest('.sc-seat');
    const fixtureEl = e.target.closest('.sc-fixture');

    // Dreh-Griff über dem markierten Instrument: Winkel um die Mitte, 15°-Raster (Shift: frei)
    const rotEl = e.target.closest('.sc-fixture-rotate');
    if (rotEl && fixtureEl) {
        const fixture = layoutFixtures().find(f => f.id === rotEl.dataset.fixtureId);
        if (!fixture) return;
        selectFixture(fixture.id);
        const r = fixtureEl.getBoundingClientRect();
        const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
        _drag = { type: 'rotate', fixture, origRot: fixtureRotation(fixture), cx, cy,
                  startAngle: Math.atan2(e.clientY - cy, e.clientX - cx), started: false, startX: e.clientX, startY: e.clientY };
        fixtureEl.classList.add('rotating');
        e.preventDefault();
        return;
    }

    // Instrumente lassen sich immer anklicken und ziehen, nicht nur im Edit-Modus
    if (fixtureEl && !e.target.closest('.sc-fixture-remove')) {
        const fixture = layoutFixtures().find(f => f.id === fixtureEl.dataset.fixtureId);
        if (!fixture) return;
        selectFixture(fixture.id);
        _drag = { type: 'fixture', fixture, origX: fixture.x, origY: fixture.y, started: false, startX: e.clientX, startY: e.clientY, scale: canvasScale(canvas) };
        e.preventDefault();
        return;
    }

    if (seatEl && !e.target.closest('.sc-seat-remove') && sc.editMode) {
        // Edit mode: start dragging seat(s) position
        const seatId = seatEl.dataset.seatId;

        // If not already selected, handle selection
        if (!sc.selectedSeats.has(seatId)) {
            if (!e.shiftKey) {
                sc.selectedSeats.clear();
            }
            sc.selectedSeats.add(seatId);
            renderSeats();
            updateSelectionInfo();
        }

        // Store original positions for all selected seats
        const origins = [];
        sc.selectedSeats.forEach(id => {
            const seat = sc.activeLayout.seats.find(s => s.id === id);
            if (seat) {
                origins.push({ seatId: id, origX: seat.x, origY: seat.y });
            }
        });

        _drag = {
            type: 'seat',
            origins,
            started: false,
            startX: e.clientX,
            startY: e.clientY,
            scale: canvasScale(canvas)
        };

        e.preventDefault();
    } else if (!seatEl && sc.editMode) {
        // Start selection rectangle
        const pt = canvasPoint(canvas, e.clientX, e.clientY);
        _drag = {
            type: 'select',
            startX: pt.x,
            startY: pt.y,
            rect: null
        };

        if (!e.shiftKey) {
            sc.selectedSeats.clear();
            renderSeats();
            updateSelectionInfo();
        }
    }
}

function handleMouseMove(e) {
    if (!_drag) return;
    const canvas = $('#scCanvas');
    if (!canvas) return;

    if (_drag.type === 'seat') {
        const dx = Math.abs(e.clientX - _drag.startX);
        const dy = Math.abs(e.clientY - _drag.startY);
        if (!_drag.started && dx + dy < 5) return;
        _drag.started = true;

        // Compute one snapped delta, apply to all seats uniformly
        const rawDx = (e.clientX - _drag.startX) / _drag.scale;
        const rawDy = (e.clientY - _drag.startY) / _drag.scale;
        const snapDx = Math.round(rawDx / 20) * 20;
        const snapDy = Math.round(rawDy / 20) * 20;

        _drag.origins.forEach(({ seatId, origX, origY }) => {
            const el = canvas.querySelector(`[data-seat-id="${seatId}"]`);
            const seat = sc.activeLayout.seats.find(s => s.id === seatId);
            if (el && seat) {
                const newX = Math.max(0, origX + snapDx);
                const newY = Math.max(0, origY + snapDy);
                el.style.left = `${newX + sc.offset.x}px`;
                el.style.top = `${newY + sc.offset.y}px`;
                el.classList.add('dragging');
                seat.x = newX;
                seat.y = newY;
            }
        });
    } else if (_drag.type === 'fixture') {
        const dx = (e.clientX - _drag.startX) / _drag.scale;
        const dy = (e.clientY - _drag.startY) / _drag.scale;
        if (!_drag.started && Math.abs(dx) + Math.abs(dy) < 5) return;
        _drag.started = true;
        _drag.fixture.x = snap(_drag.origX + dx);
        _drag.fixture.y = snap(_drag.origY + dy);
        clampFixture(_drag.fixture);
        const el = canvas.querySelector(`[data-fixture-id="${_drag.fixture.id}"]`);
        if (el) {
            el.style.left = `${_drag.fixture.x + sc.offset.x}px`;
            el.style.top = `${_drag.fixture.y + sc.offset.y}px`;
            el.classList.add('dragging');
        }
    } else if (_drag.type === 'rotate') {
        if (!_drag.started && Math.abs(e.clientX - _drag.startX) + Math.abs(e.clientY - _drag.startY) < 3) return;
        _drag.started = true;
        const a = Math.atan2(e.clientY - _drag.cy, e.clientX - _drag.cx);
        const deg = _drag.origRot + (a - _drag.startAngle) * 180 / Math.PI;
        const step = e.shiftKey ? 1 : 15;
        _drag.fixture.rotation = normalizeAngle(Math.round(deg / step) * step);
        clampFixture(_drag.fixture);
        positionFixtureEl(_drag.fixture);
    } else if (_drag.type === 'select') {
        const { x: curX, y: curY } = canvasPoint(canvas, e.clientX, e.clientY);

        const x = Math.min(_drag.startX, curX);
        const y = Math.min(_drag.startY, curY);
        const w = Math.abs(curX - _drag.startX);
        const h = Math.abs(curY - _drag.startY);

        _drag.rect = { x, y, w, h };

        let selEl = canvas.querySelector('.sc-selection-rect');
        if (!selEl) {
            selEl = document.createElement('div');
            selEl.className = 'sc-selection-rect';
            canvas.appendChild(selEl);
        }
        selEl.style.left = `${x}px`;
        selEl.style.top = `${y}px`;
        selEl.style.width = `${w}px`;
        selEl.style.height = `${h}px`;
    }
}

function handleMouseUp(e) {
    if (!_drag) return;
    const canvas = $('#scCanvas');

    if (_drag.type === 'seat' && _drag.started) {
        canvas?.querySelectorAll('.sc-seat.dragging').forEach(el => el.classList.remove('dragging'));
        _didDrag = true;
        autoSave();
    } else if (_drag.type === 'fixture') {
        canvas?.querySelectorAll('.sc-fixture.dragging').forEach(el => el.classList.remove('dragging'));
        if (_drag.started) { _didDrag = true; autoSave(); }
    } else if (_drag.type === 'rotate') {
        canvas?.querySelectorAll('.sc-fixture.rotating').forEach(el => el.classList.remove('rotating'));
        if (_drag.started) { _didDrag = true; autoSave(); }
    } else if (_drag.type === 'select' && _drag.rect) {
        // Select seats within rectangle
        const r = _drag.rect;
        sc.activeLayout.seats.forEach(seat => {
            const cx = seat.x + sc.offset.x + SEAT_W / 2;
            const cy = seat.y + sc.offset.y + SEAT_H / 2;
            if (cx >= r.x && cx <= r.x + r.w && cy >= r.y && cy <= r.y + r.h) {
                sc.selectedSeats.add(seat.id);
            }
        });
        canvas?.querySelector('.sc-selection-rect')?.remove();
        _didDrag = true;
        renderSeats();
        updateSelectionInfo();
    }

    _drag = null;
}

function handleCanvasClick(e) {
    // Skip if we just finished a drag (selection rect or seat move)
    if (_didDrag) {
        _didDrag = false;
        return;
    }

    const canvas = $('#scCanvas');
    if (!canvas) return;

    const seatEl = e.target.closest('.sc-seat');
    if (e.target.closest('.sc-fixture')) return;
    if (sc.selectedFixture) {
        // Erster Klick daneben hebt nur die Instrument-Auswahl auf (kein neuer Platz)
        sc.selectedFixture = null;
        canvas.querySelectorAll('.sc-fixture.selected').forEach(el => el.classList.remove('selected'));
        return;
    }

    if (sc.editMode && !seatEl) {
        // Edit mode: place a new seat on click
        addSeatAt(e.clientX, e.clientY);
        renderSeats();
        autoSave();
        return;
    }

    if (sc.editMode && seatEl && !e.target.closest('.sc-seat-remove')) {
        // Edit mode: clicking on seat to select
        const seatId = seatEl.dataset.seatId;
        if (e.shiftKey) {
            if (sc.selectedSeats.has(seatId)) {
                sc.selectedSeats.delete(seatId);
            } else {
                sc.selectedSeats.add(seatId);
            }
        } else {
            sc.selectedSeats.clear();
            sc.selectedSeats.add(seatId);
        }
        renderSeats();
        updateSelectionInfo();
    } else if (sc.editMode && !seatEl) {
        sc.selectedSeats.clear();
        renderSeats();
        updateSelectionInfo();
    }
}

// ============================================================
// KEYBOARD
// ============================================================

function handleKeyDown(e) {
    if (sc.destroyed) return;
    // The listener outlives a tab switch (only the markup is replaced): a chart that is not on
    // screen uses no keys.
    if (!document.getElementById('scCanvas')) return;
    // Don't handle if inside an input — or while the member dialog is open
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT') return;
    if (e.target.closest?.('dialog')) return;

    const fx = sc.selectedFixture ? layoutFixtures().find(f => f.id === sc.selectedFixture) : null;
    const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    if (fx && ARROWS[e.key]) {
        e.preventDefault();
        const step = e.shiftKey ? 5 * GRID : GRID;
        fx.x += ARROWS[e.key][0] * step;
        fx.y += ARROWS[e.key][1] * step;
        clampFixture(fx);
        positionFixtureEl(fx);
        $('#scCanvas')?.querySelector(`[data-fixture-id="${fx.id}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        autoSave();
        return;
    }
    if (fx && (e.key === 'r' || e.key === 'R') && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        rotateFixture(fx, e.shiftKey ? -15 : 15);
        return;
    }
    if (fx && (e.key === 'Delete' || e.key === 'Backspace')) {
        e.preventDefault();
        sc.activeLayout.fixtures = layoutFixtures().filter(f => f.id !== fx.id);
        sc.selectedFixture = null;
        renderSeats();
        autoSave();
        return;
    }
    if (fx && e.key === 'Escape') {
        e.preventDefault();   // "used": the help panel leaves this Escape alone
        sc.selectedFixture = null;
        $('#scCanvas')?.querySelectorAll('.sc-fixture.selected').forEach(el => el.classList.remove('selected'));
        return;
    }

    if (e.key === 'Escape') {
        // preventDefault = "used": whoever comes after (the help panel) leaves this Escape alone.
        if (sc.editMode) {
            e.preventDefault();
            toggleEditMode();
        } else if (sc.selectedSeats.size > 0) {
            e.preventDefault();
            sc.selectedSeats.clear();
            renderSeats();
            updateSelectionInfo();
        }
    }

    if ((e.key === 'Delete' || e.key === 'Backspace') && sc.editMode) {
        if (sc.selectedSeats.size > 0) {
            deleteSelectedSeats();
        }
    }

    if (e.key === 'a' && (e.ctrlKey || e.metaKey) && sc.editMode) {
        e.preventDefault();
        sc.activeLayout.seats.forEach(s => sc.selectedSeats.add(s.id));
        renderSeats();
        updateSelectionInfo();
    }
}

// ============================================================
// CONTEXT MENU
// ============================================================

function handleContextMenu(e) {
    e.preventDefault();
    document.querySelector('.sc-context-menu')?.remove();
    if (!sc.editMode) return; // Context menu only in edit mode

    const seatEl = e.target.closest('.sc-seat');
    const fixtureEl = e.target.closest('.sc-fixture');
    const menu = document.createElement('div');
    menu.className = 'sc-context-menu';

    if (fixtureEl) {
        const fx = layoutFixtures().find(f => f.id === fixtureEl.dataset.fixtureId);
        menu.innerHTML = `<div class="sc-context-item" data-action="rotate-cw">Rotate 90&deg; &#8635;</div>
            <div class="sc-context-item" data-action="rotate-ccw">Rotate 90&deg; &#8634;</div>
            <div class="sc-context-item" data-action="rotate-reset">Reset rotation</div>
            <div class="sc-context-item danger" data-action="remove-fixture">Remove</div>`;
        const rotateBy = (delta) => { menu.remove(); if (!fx) return; selectFixture(fx.id); rotateFixture(fx, delta); };
        menu.querySelector('[data-action="rotate-cw"]').addEventListener('click', () => rotateBy(90));
        menu.querySelector('[data-action="rotate-ccw"]').addEventListener('click', () => rotateBy(-90));
        menu.querySelector('[data-action="rotate-reset"]').addEventListener('click', () => rotateBy(-fixtureRotation(fx)));
        menu.querySelector('[data-action="remove-fixture"]').addEventListener('click', () => {
            menu.remove();
            sc.activeLayout.fixtures = layoutFixtures().filter(f => f.id !== fixtureEl.dataset.fixtureId);
            renderSeats();
            autoSave();
        });
        menu.style.left = `${e.clientX}px`;
        menu.style.top = `${e.clientY}px`;
        document.body.appendChild(menu);
        return;
    }

    if (seatEl) {
        const seatId = seatEl.dataset.seatId;
        const seat = sc.activeLayout.seats.find(s => s.id === seatId);

        // Select this seat if not already
        if (!sc.selectedSeats.has(seatId)) {
            sc.selectedSeats.clear();
            sc.selectedSeats.add(seatId);
            renderSeats();
            updateSelectionInfo();
        }

        menu.innerHTML = `
            ${seat?.memberId ? '<div class="sc-context-item" data-action="unassign">Remove member</div>' : ''}
            <div class="sc-context-item danger" data-action="delete-seat">Delete seat${sc.selectedSeats.size > 1 ? 's' : ''}</div>
        `;
    } else {
        menu.innerHTML = `
            <div class="sc-context-item" data-action="add-seat-here">Add seat here</div>
            <div class="sc-context-item" data-action="add-grand-piano">Add grand piano here</div>
            <div class="sc-context-item" data-action="add-piano">Add upright piano here</div>
            <div class="sc-context-item" data-action="add-organ">Add organ here</div>
        `;
    }

    menu.style.left = `${e.clientX}px`;
    menu.style.top = `${e.clientY}px`;
    document.body.appendChild(menu);

    menu.querySelectorAll('.sc-context-item').forEach(item => {
        item.addEventListener('click', () => {
            const action = item.dataset.action;
            menu.remove();

            if (action === 'unassign') {
                sc.selectedSeats.forEach(id => {
                    const s = sc.activeLayout.seats.find(s => s.id === id);
                    if (s) s.memberId = null;
                });
                renderSeats();
                autoSave();
            } else if (action === 'delete-seat') {
                deleteSelectedSeats();
            } else if (action === 'add-seat-here') {
                addSeatAt(e.clientX, e.clientY);
                renderSeats();
                autoSave();
            } else if (action === 'add-grand-piano' || action === 'add-piano' || action === 'add-organ') {
                const canvas = $('#scCanvas');
                const rect = canvas.getBoundingClientRect();
                const type = action === 'add-piano' ? 'piano' : action === 'add-organ' ? 'organ' : 'grand-piano';
                const def = FIXTURE_TYPES[type];
                const pt = canvasPoint(canvas, e.clientX, e.clientY);
                addFixture(type, pt.x - sc.offset.x - def.w / 2, pt.y - sc.offset.y - def.h / 2);
                renderSeats();
                autoSave();
            }
        });
    });
}

// ============================================================
// TOOLBAR ACTIONS
// ============================================================

function toggleEditMode() {
    sc.editMode = !sc.editMode;
    const btn = $('#scEditMode');
    const canvas = $('#scCanvas');
    const editTools = $('#scEditTools');
    if (btn) btn.classList.toggle('active', sc.editMode);
    if (canvas) canvas.classList.toggle('adding-seat', sc.editMode);
    if (editTools) editTools.style.display = sc.editMode ? 'contents' : 'none';

    // Clear selection when leaving edit mode
    if (!sc.editMode) {
        sc.selectedSeats.clear();
        sc.selectedFixture = null;
        updateSelectionInfo();
    }
    renderSeats();
}

function alignAndDistribute() {
    if (sc.selectedSeats.size < 2) {
        notify.info('Select at least 2 seats');
        return;
    }

    const seats = sc.activeLayout.seats.filter(s => sc.selectedSeats.has(s.id));

    // Align all to same Y (average) and distribute with equal X spacing
    const avgY = Math.round(seats.reduce((sum, s) => sum + s.y, 0) / seats.length);
    seats.forEach(s => { s.y = avgY; });

    if (seats.length >= 2) {
        seats.sort((a, b) => a.x - b.x);
        const minX = seats[0].x;
        const gap = 10;
        seats.forEach((s, i) => {
            s.x = minX + (SEAT_W + gap) * i;
        });
    }

    renderSeats();
    autoSave();
}

async function deleteSelectedSeats() {
    if (sc.selectedSeats.size === 0) return;

    const count = sc.selectedSeats.size;
    if (!await confirm({
        message: `Delete ${count} seat${count > 1 ? 's' : ''}?`,
        confirmText: 'Delete',
        danger: true
    })) return;

    sc.activeLayout.seats = sc.activeLayout.seats.filter(s => !sc.selectedSeats.has(s.id));
    sc.selectedSeats.clear();
    renderSeats();
    updateSelectionInfo();
    autoSave();
}

// ============================================================
// LAYOUT MANAGEMENT
// ============================================================

async function handleLayoutChange(e) {
    const layoutId = e.target.value;
    const layout = sc.data.layouts.find(l => l.id === layoutId);
    if (layout) {
        sc.data.activeLayoutId = layoutId;
        sc.activeLayout = layout;
        sc.selectedSeats.clear();
        await loadGuests();
        renderUI();
        autoSave();
    }
}

function handleAddLayout() {
    const name = prompt('Layout name:');
    if (!name || !name.trim()) return;

    const newLayout = {
        id: `layout-${Date.now()}`,
        name: name.trim(),
        seats: []
    };

    sc.data.layouts.push(newLayout);
    sc.data.activeLayoutId = newLayout.id;
    sc.activeLayout = newLayout;
    sc.selectedSeats.clear();

    // Update select
    const select = $('#scLayoutSelect');
    if (select) {
        const option = document.createElement('option');
        option.value = newLayout.id;
        option.textContent = newLayout.name;
        option.selected = true;
        select.appendChild(option);
    }

    renderSeats();
    updateSelectionInfo();
    autoSave();
    notify.success('Layout created');
}

function handleRenameLayout() {
    const name = prompt('New layout name:', sc.activeLayout.name);
    if (!name || !name.trim()) return;

    sc.activeLayout.name = name.trim();

    // Update select option
    const select = $('#scLayoutSelect');
    if (select) {
        const option = select.querySelector(`option[value="${sc.activeLayout.id}"]`);
        if (option) option.textContent = name.trim();
    }

    autoSave();
    notify.success('Layout renamed');
}

async function handleDeleteLayout() {
    if (sc.data.layouts.length <= 1) {
        notify.warning('Cannot delete the last layout');
        return;
    }

    if (!await confirm({
        message: `Delete layout "${sc.activeLayout.name}"?`,
        confirmText: 'Delete',
        danger: true
    })) return;

    sc.data.layouts = sc.data.layouts.filter(l => l.id !== sc.activeLayout.id);
    sc.activeLayout = sc.data.layouts[0];
    sc.data.activeLayoutId = sc.activeLayout.id;
    sc.selectedSeats.clear();

    // Re-render full UI to update select
    renderUI();
    autoSave();
    notify.success('Layout deleted');
}

// ============================================================
// WOCHENPLÄNE (Plan für eine Messe/Probe, 14.10.2026)
// ============================================================
// Ein Wochenplan ist eine Kopie eines Standard-Layouts mit dienstId, date, kind, baseLayoutId und
// absent (Benutzer-IDs). Abwesende bleiben bis „Close gaps" ausgegraut auf ihrem Platz; „Close gaps"
// rückt je Reihe zur Mitte zusammen. Beim Anlegen bekommt die Assistenz das Todo „Name cards"
// (api/seating-todo.php), das Todo „Seating plan" des Music Directors ist dann erledigt.

function isPlan(l) { return !!l?.dienstId; }
function planAbsent() { return new Set(isPlan(sc.activeLayout) ? (sc.activeLayout.absent || []).map(Number) : []); }

function planInfoText() {
    const n = planAbsent().size;
    const known = new Set(sc.members.map(m => m.id));
    const seated = sc.activeLayout.seats.filter(s => known.has(s.memberId) && !planAbsent().has(s.memberId)).length;
    return `${seated} seated · ${n} absent`;
}

function todayLocalISO() {
    return parishToday();
}

// Archiv (15.10.2026): Pläne, deren Termin vorbei ist (ab dem Tag danach), verschwinden aus dem Dropdown und
// stehen unter „Archive" — sie bleiben erhalten (wer saß wo, wer fehlte) und lassen sich dort öffnen und bearbeiten.
// Vorher löschte der Editor sie nach 28 Tagen.
function isArchived(l) { return isPlan(l) && !!l.date && String(l.date).slice(0, 10) < todayLocalISO(); }

/** Beim Öffnen nicht in einem archivierten Plan landen: zurück zum zuletzt benutzten Standard-Layout. */
function leaveArchivedPlan() {
    if (!isArchived(sc.activeLayout)) return;
    const std = sc.data.layouts.filter(l => !isPlan(l));
    const next = std.find(l => l.id === sc.data.lastStandardId) || std[0]
        || sc.data.layouts.filter(l => isPlan(l) && !isArchived(l))[0];
    if (!next) return;
    sc.activeLayout = next;
    sc.data.activeLayoutId = next.id;
}

/** Dialog „Archive": vergangene Pläne, neueste zuerst; Klick öffnet den Plan zum Ansehen/Bearbeiten. */
function openArchiveDialog() {
    const past = sc.data.layouts.filter(isArchived).sort((a, b) => String(b.date).localeCompare(String(a.date)));
    if (!past.length) { notify.info('No archived plans yet.'); return; }
    const info = l => {
        const absent = new Set((l.absent || []).map(Number));
        const seated = l.seats.filter(s => s.memberId && !absent.has(Number(s.memberId))).length;   // inkl. Substitutes
        return `${seated} seated · ${absent.size} absent`;
    };
    document.querySelector('.sc-plan-dialog')?.remove();
    const dlg = document.createElement('div');
    dlg.className = 'sc-plan-dialog';
    dlg.innerHTML = `<div class="sc-plan-dialog-box" role="dialog" aria-label="Archived seating plans">
        <h3>Archive</h3>
        <p>Plans of past Masses and rehearsals. Open one to see who sat where and who was absent — you can still edit it.</p>
        <ul class="sc-archive-list">${past.map(l => `<li><button type="button" class="sc-archive-item" data-id="${escapeHtml(l.id)}">
            <span class="sc-archive-name">${escapeHtml(l.name)}</span><span class="sc-archive-meta">${info(l)}</span></button></li>`).join('')}</ul>
        <div class="sc-plan-dialog-actions"><button type="button" class="sc-btn" data-cancel>Close</button></div></div>`;
    document.body.appendChild(dlg);
    const close = () => dlg.remove();
    dlg.addEventListener('click', async (e) => {
        if (e.target === dlg || e.target.closest('[data-cancel]')) { close(); return; }
        const item = e.target.closest('.sc-archive-item');
        if (!item) return;
        const layout = sc.data.layouts.find(l => l.id === item.dataset.id);
        close();
        if (layout) await activateLayout(layout);
    });
    dlg.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } });
    dlg.querySelector('.sc-archive-item')?.focus();
}

async function seatingApi(params, body) {
    const opts = { credentials: 'same-origin' };
    if (body) {
        opts.method = 'POST';
        opts.headers = { 'Content-Type': 'application/json' };   // CSRF-Token setzt der globale Fetch-Interceptor
        opts.body = JSON.stringify(body);
    }
    const res = await fetch(SEATING_TODO_API + (params ? '?' + new URLSearchParams(params) : ''), opts);
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.error || `HTTP ${res.status}`);
    return d;
}

/** Standard-Layout, das zum Termin passt: Probe → „Rehearsal…", sonst „Church…", sonst das zuletzt aktive. */
function defaultBaseFor(kind) {
    const std = sc.data.layouts.filter(l => !isPlan(l) && l.seats.length);
    const rx = kind === 'Rehearsal' ? /rehears/i : /church|mass/i;
    return std.find(l => rx.test(l.name)) || std.find(l => l.id === sc.data.lastStandardId) || std[0] || null;
}

/** Dialog „Plan for date": Termin (die nächsten Wochen des Chors) und Vorlage wählen. Bei vorhandenem Plan direkt öffnen. */
async function openPlanDialog(dienstId = null) {
    if (dienstId) {
        const existing = sc.data.layouts.find(l => Number(l.dienstId) === dienstId);
        if (existing) { await activateLayout(existing); return; }
    }
    let services = [];
    try { services = (await seatingApi({ services: 1, choir: sc.choirId })).services || []; }
    catch (e) { notify.error('Could not load the dates: ' + e.message); return; }
    if (dienstId && !services.some(x => x.id === dienstId)) {
        try { const one = await seatingApi({ service: dienstId }); if (one.service) services.unshift(one.service); } catch (e) { /* unten gemeldet */ }
    }
    if (!services.length) { notify.warning('No upcoming Masses or rehearsals for this choir.'); return; }
    const std = sc.data.layouts.filter(l => !isPlan(l) && l.seats.length);
    if (!std.length) { notify.warning('Set up a standard seating layout first.'); return; }

    document.querySelector('.sc-plan-dialog')?.remove();
    const pre = services.find(x => x.id === dienstId) || services.find(x => !sc.data.layouts.some(l => Number(l.dienstId) === x.id)) || services[0];
    const dlg = document.createElement('div');
    dlg.className = 'sc-plan-dialog';
    dlg.innerHTML = `<div class="sc-plan-dialog-box" role="dialog" aria-label="Seating plan for one date">
        <h3>Seating plan for one date</h3>
        <p>Copies a standard layout. Changes stay in this plan — the standard layout is not touched.</p>
        <label>Mass or rehearsal
            <select id="scPlanService">${services.map(x => {
                const has = sc.data.layouts.some(l => Number(l.dienstId) === x.id);
                return `<option value="${x.id}" ${x.id === pre.id ? 'selected' : ''}>${escapeHtml(x.label)}${has ? ' — plan exists' : ''}</option>`;
            }).join('')}</select></label>
        <label>Based on
            <select id="scPlanBase">${std.map(l => `<option value="${l.id}">${escapeHtml(l.name)}</option>`).join('')}</select></label>
        <div class="sc-plan-dialog-actions">
            <button type="button" class="sc-btn" data-cancel>Cancel</button>
            <button type="button" class="sc-btn sc-btn-primary" data-create>Create plan</button>
        </div></div>`;
    document.body.appendChild(dlg);
    const svcSel = dlg.querySelector('#scPlanService');
    const baseSel = dlg.querySelector('#scPlanBase');
    const syncBase = () => {
        const x = services.find(v => v.id === Number(svcSel.value));
        const b = defaultBaseFor(x?.kind);
        if (b) baseSel.value = b.id;
        const has = sc.data.layouts.find(l => Number(l.dienstId) === Number(svcSel.value));
        dlg.querySelector('[data-create]').textContent = has ? 'Open plan' : 'Create plan';
    };
    syncBase();
    svcSel.addEventListener('change', syncBase);
    const close = () => dlg.remove();
    dlg.addEventListener('click', (e) => { if (e.target === dlg || e.target.closest('[data-cancel]')) close(); });
    dlg.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } });
    dlg.querySelector('[data-create]').addEventListener('click', async () => {
        const x = services.find(v => v.id === Number(svcSel.value));
        const has = sc.data.layouts.find(l => Number(l.dienstId) === x.id);
        close();
        if (has) await activateLayout(has);
        else await createPlan(x, sc.data.layouts.find(l => l.id === baseSel.value));
    });
    svcSel.focus();
}

async function activateLayout(layout) {
    if (!isPlan(layout)) sc.data.lastStandardId = layout.id;
    sc.activeLayout = layout;
    sc.data.activeLayoutId = layout.id;
    sc.selectedSeats.clear();
    if (sc.editMode) sc.editMode = false;
    await loadGuests();
    renderUI();
    autoSave();
}

async function createPlan(service, base) {
    if (!service || !base) return;
    const rows = seatRows(base);
    const rowOf = new Map();
    rows.forEach((r, i) => r.seats.forEach(st => rowOf.set(st.id, i)));
    const stamp = Date.now();
    const plan = {
        id: `plan-${service.id}-${stamp}`,
        name: service.short,
        dienstId: service.id,
        date: service.date,
        kind: service.kind,
        baseLayoutId: base.id,
        createdAt: new Date().toISOString(),   // parish-time-ok: a moment (UTC, ISO)
        // nur Personen, die heute im Chor sind (alte IDs in einer Vorlage bleiben leere Plätze)
        seats: base.seats.map((st, i) => ({ id: `seat-${stamp}-${i}`, x: st.x, y: st.y, row: rowOf.get(st.id) ?? 0,
            memberId: sc.members.some(m => m.id === st.memberId) ? st.memberId : null })),
        fixtures: JSON.parse(JSON.stringify(base.fixtures || [])),
        absent: [],
        absentFromRequests: []
    };
    // Abwesenheiten des Termins (genehmigt oder beantragt) gleich eintragen
    const memberIds = new Set(sc.members.map(m => m.id));
    const req = (service.absent || []).map(Number).filter(id => memberIds.has(id));
    plan.absent = [...req];
    plan.absentFromRequests = [...req];
    plan.seats.forEach(st => { if (req.includes(st.memberId)) st.memberId = null; });
    sc.data.lastStandardId = base.id;
    sc.data.layouts.push(plan);
    sc.activeLayout = plan;
    sc.data.activeLayoutId = plan.id;
    sc.selectedSeats.clear();
    sc.editMode = false;
    await loadGuests();
    renderUI();
    await saveToServer();
    notify.success(req.length ? `Plan created — ${req.length} absent from the absence requests` : 'Plan created');
    try {
        const r = await seatingApi(null, { action: 'created', choir: Number(sc.choirId), dienstId: service.id });
        if (r.cardsTodo) notify.info('Name cards task added for ' + (r.cardsFor || 'the assistant'));
        syncCardsPdf();   // das Todo gibt es erst jetzt
    } catch (e) { logger.warn('SeatingChart: todo update failed', e); }
}

/** Jemanden im Wochenplan als abwesend markieren (Platz wird frei) oder zurückholen: auf den Platz aus der Vorlage, falls frei, sonst in die Liste. */
function setAbsent(userId, on, { keepSeats = false } = {}) {
    const plan = sc.activeLayout;
    if (!isPlan(plan)) return;
    const set = new Set((plan.absent || []).map(Number));
    if (on) set.add(userId); else set.delete(userId);
    plan.absent = [...set];
    // Abwesend → Platz sofort frei, damit ihn jemand anderes übernehmen kann (Nutzerwunsch 14.10.2026)
    if (on) plan.seats.forEach(st => { if (st.memberId === userId) st.memberId = null; });
    if (!on && !keepSeats && !plan.seats.some(st => st.memberId === userId)) {
        const base = sc.data.layouts.find(l => l.id === plan.baseLayoutId);
        const home = base?.seats.find(st => st.memberId === userId);
        const free = home && plan.seats.find(st => st.x === home.x && st.y === home.y && (!st.memberId || set.has(st.memberId)));
        if (free) free.memberId = userId;
    }
    renderUI();
    autoSave();
}

/**
 * Reihen eines Layouts: gespeicherte seat.row, sonst — mit Flügel — Abstand zum Flügel (Halbkreis),
 * sonst gleiche Höhe. Jede Reihe wird an breiten Lücken (Mittelgang) in Blöcke geteilt.
 * @return [{ seats: [...], anchorX }]  Sitze je Reihe/Block von links nach rechts
 */
function seatRows(layout) {
    const seats = layout.seats.map(st => ({ ...st, cx: st.x + SEAT_W / 2, cy: st.y + SEAT_H / 2 }));
    if (!seats.length) return [];
    const piano = (layout.fixtures || []).find(f => f.type === 'grand-piano');
    let anchorX = seats.reduce((a, st) => a + st.cx, 0) / seats.length;
    const cluster = (key, gap) => {
        const sorted = [...seats].sort((a, b) => key(a) - key(b));
        const out = [];
        sorted.forEach(st => {
            const last = out[out.length - 1];
            if (last && key(st) - key(last[last.length - 1]) <= gap) last.push(st); else out.push([st]);
        });
        return out;
    };
    let groups;
    if (seats.every(st => Number.isFinite(st.row))) {
        const m = new Map(); seats.forEach(st => { if (!m.has(st.row)) m.set(st.row, []); m.get(st.row).push(st); });
        groups = [...m.values()];
    } else {
        groups = cluster(st => st.cy, SEAT_H * 0.6);
        if (piano) {
            const b = fixtureBox(piano);
            const pcx = (b.minX + b.maxX) / 2, pcy = (b.minY + b.maxY) / 2;
            const arcs = cluster(st => Math.hypot(st.cx - pcx, st.cy - pcy), 36);
            if (arcs.length < groups.length) { groups = arcs; anchorX = pcx; }
        }
    }
    if (piano) { const b = fixtureBox(piano); anchorX = (b.minX + b.maxX) / 2; }
    const blocks = [];
    groups.forEach(g => {
        g.sort((a, b) => a.cx - b.cx);
        let cur = [g[0]];
        for (let i = 1; i < g.length; i++) {
            if (Math.hypot(g[i].cx - g[i - 1].cx, g[i].cy - g[i - 1].cy) > SEAT_W * 1.8) { blocks.push(cur); cur = []; }
            cur.push(g[i]);
        }
        blocks.push(cur);
    });
    return blocks.map(b => ({ seats: b, anchorX }));
}

/** Je Reihe/Block die Anwesenden in Reihenfolge auf die mittigsten Plätze setzen; Abwesende verlassen ihren Platz. */
function closeGaps() {
    const plan = sc.activeLayout;
    if (!isPlan(plan)) return;
    const absent = planAbsent();
    const byId = new Map(plan.seats.map(st => [st.id, st]));
    let moved = 0;
    seatRows(plan).forEach(({ seats, anchorX }) => {
        const present = seats.filter(st => st.memberId && !absent.has(st.memberId)).map(st => st.memberId);
        const k = present.length, n = seats.length;
        let best = 0, bestD = Infinity;
        for (let w = 0; w <= n - k; w++) {
            const mid = k ? seats.slice(w, w + k).reduce((a, st) => a + st.cx, 0) / k : anchorX;
            const d = Math.abs(mid - anchorX);
            if (d < bestD - 0.5) { bestD = d; best = w; }
        }
        seats.forEach((st, i) => {
            const want = i >= best && i < best + k ? present[i - best] : null;
            const real = byId.get(st.id);
            if (real.memberId !== want) { if (want) moved++; real.memberId = want; }
        });
    });
    renderUI();
    autoSave();
    notify.success(moved ? `Moved together — ${moved} seat change${moved === 1 ? '' : 's'}` : 'No gaps to close');
}

// ============================================================
// PDF EXPORT
// ============================================================

/** PDF des aktiven Layouts: herunterladen oder (send) als Druckauftrag an die Assistenz (api/seating-todo.php print). */
/** Sitzplan-PDF des aktiven Layouts (Letter quer) — fuer Export, Druckauftrag und das Name-Cards-Todo. null = keine Plaetze */
async function buildPlanPdf({ quiet = false } = {}) {
    const jsPDF = await loadJsPDF();
    const doc = new jsPDF('l', 'pt', 'letter'); // Letter quer (US-Drucker im Büro)

    const PAGE_W = 792;
    const PAGE_H = 612;
    const MARGIN = 40;
    const USABLE_W = PAGE_W - 2 * MARGIN;
    const USABLE_H = PAGE_H - 100; // Leave room for header + footer

    const seats = sc.activeLayout.seats;
    const fixtures = layoutFixtures();
    if (seats.length === 0) {
        if (!quiet) notify.warning('No seats to export');
        return null;
    }

    // Calculate bounding box
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    seats.forEach(s => {
        minX = Math.min(minX, s.x);
        minY = Math.min(minY, s.y);
        maxX = Math.max(maxX, s.x + SEAT_W);
        maxY = Math.max(maxY, s.y + SEAT_H);
    });
    fixtures.forEach(f => {
        const b = fixtureBox(f);
        minX = Math.min(minX, b.minX);
        minY = Math.min(minY, b.minY);
        maxX = Math.max(maxX, b.maxX);
        maxY = Math.max(maxY, b.maxY);
    });

    const contentW = maxX - minX || 1;
    const contentH = maxY - minY || 1;
    const scale = Math.min(USABLE_W / contentW, USABLE_H / contentH, 1.5);

    // Header
    const choirColor = sc.choir.Color || '#CC9500';
    const [hr, hg, hb] = hexToRgb(choirColor);
    doc.setFillColor(hr, hg, hb);
    doc.rect(0, 0, PAGE_W, 50, 'F');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(18);
    doc.setTextColor(255, 255, 255);
    doc.text(`${sc.choir.Name} - ${sc.activeLayout.name}`, MARGIN, 33);

    const offsetX = MARGIN + (USABLE_W - contentW * scale) / 2;
    const offsetY = 70;

    const colors = { ...sc.voiceColors, default: '#94a3b8' };

    fixtures.forEach(f => {
        const def = FIXTURE_TYPES[f.type] || FIXTURE_TYPES.piano;
        // Gleiche Draufsicht wie im Editor (fixtureSvg), gedreht um die Mitte wie CSS rotate:
        // P() bildet Form-Koordinaten (auch Bézier-Kontrollpunkte) auf die Seite ab.
        const rot = fixtureRotation(f);
        const t = rot * Math.PI / 180, ct = Math.cos(t), st = Math.sin(t);
        const ccx = offsetX + (f.x + def.w / 2 - minX) * scale;
        const ccy = offsetY + (f.y + def.h / 2 - minY) * scale;
        const P = (px, py) => {
            const dx = (px - def.w / 2) * scale, dy = (py - def.h / 2) * scale;
            return [ccx + dx * ct - dy * st, ccy + dx * st + dy * ct];
        };
        // doc.lines erwartet Segmente relativ zum jeweils vorigen Punkt
        const relPath = (pts) => pts.slice(1).map((p, i) => [p[0] - pts[i][0], p[1] - pts[i][1]]);
        const rectPts = (r) => [[r.x, r.y], [r.x + r.w, r.y], [r.x + r.w, r.y + r.h], [r.x, r.y + r.h]].map(([px, py]) => P(px, py));
        const [start, ...segs] = def.outline;
        let prev = P(start[0], start[1]);
        const rel = segs.map(([c, ...v]) => {
            const pts = c === 'L' ? [P(v[0], v[1])] : [P(v[0], v[1]), P(v[2], v[3]), P(v[4], v[5])];
            const seg = pts.flatMap(p => [p[0] - prev[0], p[1] - prev[1]]);
            prev = pts[pts.length - 1];
            return seg;
        });
        const [fr, fg, fb] = hexToRgb(def.fill);
        doc.setFillColor(fr, fg, fb);
        doc.setDrawColor(0, 0, 0);
        doc.setLineWidth(1);
        const s0 = P(start[0], start[1]);
        doc.lines(rel, s0[0], s0[1], [1, 1], 'FD', true);
        fixtureKeyboards(def).forEach(k => {
            doc.setFillColor(255, 255, 255);
            doc.setLineWidth(0.4);
            const kp = rectPts(k);
            doc.lines(relPath(kp), kp[0][0], kp[0][1], [1, 1], 'FD', true);
            doc.setFillColor(17, 17, 17);
            fixtureKeys(k).black.forEach(b => { const bp = rectPts(b); doc.lines(relPath(bp), bp[0][0], bp[0][1], [1, 1], 'F', true); });
        });
        doc.setFont('helvetica', 'bold');
        const fs = Math.max(6, 9 * scale);
        doc.setFontSize(fs);
        doc.setTextColor(255, 255, 255);
        // Beschriftung wie im SVG: Mittelpunkt labelAt, um 180° gedreht (Unterkante zu den Tasten).
        // Leserichtung = (-ct, -st), „unten“ der Buchstaben = (st, -ct); Grundlinie ≈ 0.35·fs unter der Mitte.
        // jsPDF dreht gegen den Uhrzeigersinn, daher angle = -(rot + 180).
        const label = (f.label || def.label).toUpperCase();
        const tw = doc.getTextWidth(label);
        const [lx, ly] = P(def.labelAt[0], def.labelAt[1]);
        doc.text(label, lx + (tw / 2) * ct + 0.35 * fs * st, ly + (tw / 2) * st - 0.35 * fs * ct, { angle: -(rot + 180) });
    });

    seats.forEach(s => {
        const member = s.memberId && !planAbsent().has(s.memberId) ? sc.members.find(m => m.id === s.memberId) : null;
        const color = member ? (colors[member.mainVoice] || colors.default) : '#cbd5e1';
        const [cr, cg, cb] = hexToRgb(color);

        const x = offsetX + (s.x - minX) * scale;
        const y = offsetY + (s.y - minY) * scale;
        const w = SEAT_W * scale;
        const h = SEAT_H * scale;

        // Seat rectangle
        doc.setDrawColor(cr, cg, cb);
        doc.setLineWidth(member ? 2 : 1);
        if (member) {
            doc.setFillColor(255, 255, 255);
        } else {
            doc.setFillColor(248, 250, 252);
        }
        doc.roundedRect(x, y, w, h, 4, 4, 'FD');

        // Color left border
        if (member) {
            doc.setFillColor(cr, cg, cb);
            doc.rect(x, y + 2, 3, h - 4, 'F');
        }

        if (member) {
            // First name
            doc.setFont('helvetica', 'bold');
            fitFont(doc, member.firstName, Math.max(8, 11 * scale), w - 6);
            doc.setTextColor(30, 41, 59);
            doc.text(member.firstName, x + w / 2, y + h * 0.30, { align: 'center' });

            // Last name
            doc.setFont('helvetica', 'normal');
            fitFont(doc, member.lastName, Math.max(7, 10 * scale), w - 6);
            doc.setTextColor(71, 85, 105);
            doc.text(member.lastName, x + w / 2, y + h * 0.52, { align: 'center' });

            // Voice
            const voiceText = member.voice || member.mainVoice || '';
            if (voiceText) {
                doc.setFontSize(Math.max(6, 8 * scale));
                doc.setTextColor(cr, cg, cb);
                doc.text(voiceText, x + w / 2, y + h * 0.74, { align: 'center' });
            }

            // Section leader star
            if (member.isSL) {
                doc.setFontSize(Math.max(7, 9 * scale));
                doc.setTextColor(217, 119, 6);
                doc.text('*', x + w - 10, y + 12);
            }
        } else {
            doc.setFont('helvetica', 'italic');
            doc.setFontSize(Math.max(6, 7 * scale));
            doc.setTextColor(148, 163, 184);
            doc.text('Empty', x + w / 2, y + h / 2 + 3, { align: 'center' });
        }
    });

    // Footer
    doc.setFontSize(8);
    doc.setTextColor(148, 163, 184);
    const generatedAt = formatInstant(new Date(), { year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' });
    doc.text(`Generated on ${generatedAt}`, PAGE_W / 2, PAGE_H - 20, { align: 'center' });

    const fileName = sc.choir.Name.replace(/[^a-zA-Z0-9]/g, '_');
    const pdfName = `${fileName}_SeatingChart_${sc.activeLayout.name.replace(/[^\w\- ]+/g, '').trim()}.pdf`;
    return { doc, pdfName };
}

/** „S1 (high)" → „Soprano 1", „Tenor 2" bleibt, „Tenor" + Profil „T1" → „Tenor 1" — Stimmgruppe fuer die Namensschilder (immer mit 1/2, wenn bekannt) */
function voiceGroupLabel(m) {
    if (/^baritone/i.test(String(m.voice || '').trim())) return 'Baritone';
    const main = m.mainVoice || mainVoiceOf(m.voice);
    if (!main) return m.voice || '';
    let n = String(m.voice || '').match(/(\d)/)?.[1] || '';
    if (!n && m.profileVoice && mainVoiceOf(m.profileVoice) === main) n = String(m.profileVoice).match(/(\d)/)?.[1] || '';
    return n ? `${main} ${n}` : main;
}

/** Gastsänger der Woche (Termin bis folgender Sonntag), die noch nicht auf einem Platz sitzen — fuer die Namensschilder. */
async function weekGuestTags(seenUserIds) {
    const l = sc.activeLayout;
    if (!isPlan(l) || !l.dienstId) return [];
    try {
        const d = await seatingApi({ tagGuests: l.dienstId, choir: sc.choirId });
        return (d.guests || []).filter(g => !seenUserIds.has(g.id)).map(g => ({
            id: 'guest-' + g.id, userId: g.id, firstName: g.first, lastName: g.last, name: `${g.first} ${g.last}`.trim(),
            voice: g.voice, mainVoice: mainVoiceOf(g.voice), isGuest: true,
        }));
    } catch (e) { logger.warn('SeatingChart: guest name tags not loaded', e); return []; }
}

/**
 * Namensschilder des aktiven Wochenplans (ein Schild pro Seite, Letter quer, schwarz): Name und Stimmgruppe mittig.
 * Reihenfolge wie im Plan (Reihe fuer Reihe, links nach rechts), damit man sie der Reihe nach auf die Stuehle legt.
 * Nur besetzte Plaetze ohne Abwesende. null = niemand sitzt.
 */
async function buildNameTagsPdf() {
    const absent = planAbsent();
    const byId = new Map(sc.members.map(m => [m.id, m]));
    const people = [];
    const seen = new Set();
    seatRows(sc.activeLayout).forEach(r => r.seats.forEach(st => {
        const m = st.memberId && !absent.has(st.memberId) ? byId.get(st.memberId) : null;
        if (m && !seen.has(m.id)) { seen.add(m.id); people.push(m); }
    }));
    // Gastsänger der Woche (Mittwoch + folgender Sonntag) dazu, auch ohne Platz im Plan (18.11.2026)
    people.push(...await weekGuestTags(new Set(people.map(m => Number(m.userId || 0)).filter(Boolean))));
    if (!people.length) return null;
    const doc = await renderNameTags(people);
    const choirName = sc.choir.Name.replace(/[^a-zA-Z0-9]/g, '_');
    return { doc, pdfName: `${choirName}_NameTags_${sc.activeLayout.name.replace(/[^\w\- ]+/g, '').trim()}.pdf` };
}

/** Namensschilder als jsPDF (seit 18.11.2026: ein Schild pro Seite, Letter quer, alles schwarz) — auch ohne offenen Sitzplan nutzbar. */
export async function renderNameTags(people) {
    const jsPDF = await loadJsPDF();
    const doc = new jsPDF('l', 'pt', 'letter');
    const W = 792, H = 612, MAXW = W - 96;
    people.forEach((m, i) => {
        if (i > 0) doc.addPage();
        const name = `${m.firstName || ''} ${m.lastName || ''}`.trim() || m.name;
        const voice = voiceGroupLabel(m);
        doc.setTextColor(0, 0, 0);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(96);
        // Zu lang fuer eine Zeile (Doppelnamen) → Vor- und Nachname untereinander statt winziger Schrift
        const twoLines = doc.getTextWidth(name) > MAXW && m.firstName && m.lastName;
        let bottom;
        if (twoLines) {
            const top = voice ? H / 2 - 60 : H / 2 - 30;
            fitFont(doc, m.firstName, 88, MAXW);
            doc.text(m.firstName, W / 2, top, { align: 'center' });
            fitFont(doc, m.lastName, 88, MAXW);
            doc.text(m.lastName, W / 2, top + 96, { align: 'center' });
            bottom = top + 96;
        } else {
            fitFont(doc, name, 96, MAXW);
            bottom = voice ? H / 2 + 10 : H / 2 + 34;
            doc.text(name, W / 2, bottom, { align: 'center' });
        }
        if (voice) {
            doc.setFont('helvetica', 'normal');
            doc.setFontSize(48);
            doc.text(voice, W / 2, bottom + 80, { align: 'center' });
        }
    });
    return doc;
}

// Name-Cards-Todo (28.10.2026): die PDF des Wochenplans haengt am offenen Todo „Name cards — …", damit die
// Assistenz sie per Klick laden kann statt in den Plan zu springen; dazu die Namensschilder zum Ausdrucken. Erneuert, sobald der Plan geoeffnet oder
// geaendert wird (eigener, laengerer Takt als autoSave — die PDF entsteht im Browser).
async function syncCardsPdf() {
    const l = sc.activeLayout;
    if (sc.destroyed || !isPlan(l) || isArchived(l) || !authService.isAdmin()) return;
    try {
        // Sitzplan zuerst (der Klick aufs Todo oeffnet ihn), danach die Namensschilder
        const built = [await buildPlanPdf({ quiet: true }), await buildNameTagsPdf()].filter(Boolean);
        if (!built.length || sc.activeLayout !== l) return;
        const files = built.map(b => { const u = b.doc.output('datauristring'); return { fileName: b.pdfName, pdf: u.slice(u.indexOf(',') + 1) }; });
        await seatingApi(null, { action: 'cards_pdf', choir: Number(sc.choirId), dienstId: l.dienstId, files });
    } catch (e) { logger.warn('SeatingChart: name cards PDF failed', e); }
}
const syncCardsPdfSoon = debounce(syncCardsPdf, 5000);

async function handleExportPdf(send = false) {
    const btn = $(send ? '#scSendPrint' : '#scExportPdf');
    const btnHtml = btn?.innerHTML;
    if (btn) {
        btn.disabled = true;
        btn.textContent = send ? 'Sending...' : 'Generating...';
    }

    try {
        const built = await buildPlanPdf();
        if (!built) return;
        const { doc, pdfName } = built;
        if (!send) {
            doc.save(pdfName);
            notify.success('PDF exported');
            return;
        }
        const dataUri = doc.output('datauristring');
        const r = await seatingApi(null, {
            action: 'print', choir: Number(sc.choirId), layoutId: sc.activeLayout.id, layoutName: sc.activeLayout.name,
            dienstId: sc.activeLayout.dienstId || null, fileName: pdfName, pdf: dataUri.slice(dataUri.indexOf(',') + 1)
        });
        notify.success(`${r.updated ? 'Print task updated' : 'Sent to print'} — ${r.assignee || 'the assistant'} has it in the to-do list`);
    } catch (err) {
        logger.error('SeatingChart PDF export failed', err);
        notify.error(send ? 'Could not send to print: ' + err.message : 'PDF export failed');
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = btnHtml;
        }
    }
}

/** Schrift so weit verkleinern, dass der Text in einer Zeile ins Kästchen passt (lange Doppelnamen überlappten sonst die Stimme). */
function fitFont(doc, text, size, maxW) {
    doc.setFontSize(size);
    while (size > 4 && doc.getTextWidth(String(text || '')) > maxW) doc.setFontSize(size -= 0.5);
}

async function loadJsPDF() {
    if (window.jspdf?.jsPDF) return window.jspdf.jsPDF;

    return new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = 'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js';
        script.onload = () => {
            if (window.jspdf?.jsPDF) resolve(window.jspdf.jsPDF);
            else reject(new Error('jsPDF not loaded'));
        };
        script.onerror = () => reject(new Error('Failed to load jsPDF'));
        document.head.appendChild(script);
    });
}

function hexToRgb(hex) {
    const num = parseInt((hex || '#94a3b8').replace('#', ''), 16);
    return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}
