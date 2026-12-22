/**
 * /modules/Choir/PracticePage.js — Übungsseite eines Chors verwalten (10.10.2026).
 * Öffnet sich über „Practice“ auf der Chor-Seite (Choir.js). Daten: api/practice.php (api/practice-lib.php).
 *  - Begrüßungstext (Schalter je Chor im Chor-Formular, Choir.js), Archiv (Stück-Auswahl, Notiz je Stück; immer alphabetisch).
 *    Alle Stücke des Chors aus Messen/Konzerten/Proben der nächsten zwei Monate stehen automatisch im Archiv (Badge nur
 *    mit nächster Messe/Konzert, keine Proben; kein Entfernen; Notizfeld entfernt 10.10.2026). Was nicht mehr vorkommt, verschwindet;
 *    Handzeilen zu vergangenen Messen räumt der Server auf (ppArchiveCleanup).
 *  - Stück-Auswahl: Dropdown unter dem Suchfeld; ohne Suchwort zuletzt geprobte Stücke des Chors, sonst wortweise
 *    UND-Suche wie im Archiv (Teil-Titel + Teil-Name, Vor-/Nachname egal). Klick oder Enter fügt hinzu, die Liste
 *    bleibt offen, damit mehrere Stücke nacheinander gehen. Pfeiltasten wählen, Esc schließt.
 *  - Diese Woche: nächste Probe und nächste Messe, wie die Seite sie zieht; Mitgliederliste als zugeklappte Karte
 *  - Vorschau (eigener 2-h-Link), „Email link“ (Mail-Fenster mit {PracticeTracks}), Statistik je Mitglied
 */
import { modalManager } from '/src/components/modal-manager.js';
import { authService } from '/src/core/auth-service.js';
import { notify } from '/src/core/notifications.js';
import { confirm } from '/src/core/confirmDialog.js';
import { escapeHtml as esc, normalizeText } from '/src/core/utils.js';
import { formatDay, formatInstant } from '/src/core/parish-time.js';

const API = '/api/practice.php';

async function api(params, body) {
    const res = await fetch(API + (params ? '?' + new URLSearchParams(params) : ''), body ? {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': authService.getCsrfToken?.() || '' },
        body: JSON.stringify(body),
    } : { credentials: 'same-origin' });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.error || `HTTP ${res.status}`);
    return d;
}

const day = (iso) => formatDay(iso, { weekday: 'short', month: 'short', day: 'numeric' });
/** UTC-Zeitstempel der DB → Ortszeit der Gemeinde */
function when(utc) {
    return formatInstant(utc, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }, 'UTC');
}

/** Suchwörter im Text hervorheben (wortweise, wie die Suche selbst) */
function mark(text, words) {
    const safe = esc(text);
    if (!words?.length) return safe;
    const rx = words.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
    try { return safe.replace(new RegExp(`(${rx})`, 'ig'), '<mark>$1</mark>'); } catch { return safe; }
}

function ensureStyles() {
    if (document.getElementById('ppAdminStyles')) return;
    const s = document.createElement('style');
    s.id = 'ppAdminStyles';
    s.textContent = `
.ppa-modal { width: 1480px; max-width: calc(100vw - var(--sidebar-w, 0px) - 32px); background: var(--color-bg-subtle, #f7f7fa); }
.ppa-modal mark { background: #fde68a; color: inherit; padding: 0 1px; border-radius: 2px; }
.ppa-head { display: flex; align-items: center; gap: 12px; padding: 14px 22px; background: linear-gradient(135deg, var(--brand-gold, #CC9500), var(--brand-mid, #E0B53D)); color: #fff; flex-shrink: 0; }
.ppa-head h2 { margin: 0; font-size: 1.15rem; font-weight: 600; flex: 1; color: #fff; display: flex; align-items: center; gap: 10px; min-width: 0; }
.ppa-head h2 small { font-weight: 500; opacity: .85; font-size: .85rem; }
.ppa-head .ppa-hb { display: inline-flex; align-items: center; gap: 6px; font: inherit; font-size: .88rem; font-weight: 600; padding: 7px 14px; border-radius: 8px; cursor: pointer; border: 1px solid rgba(255,255,255,.55); background: rgba(255,255,255,.16); color: #fff; }
.ppa-head .ppa-hb:hover { background: rgba(255,255,255,.28); }
.ppa-head .ppa-hb.primary { background: #fff; color: var(--color-primary, #1E3A5F); border-color: #fff; }
.ppa-head .ppa-hb.primary:hover { background: #fdf6e3; }
.ppa-head .ppa-hb:disabled { opacity: .6; cursor: default; }
.ppa-x { background: rgba(255,255,255,.18); border: 0; width: 32px; height: 32px; border-radius: 50%; font-size: 1.3rem; line-height: 1; cursor: pointer; color: #fff; margin-left: 4px; }
.ppa-x:hover { background: rgba(255,255,255,.32); }
.ppa-strip { display: flex; align-items: center; gap: 16px; flex-wrap: wrap; padding: 9px 22px; background: var(--card-bg, #fff); border-bottom: 1px solid var(--hairline); font-size: .84rem; color: var(--color-text-muted, #64748b); }
.ppa-strip .pill { display: inline-flex; align-items: center; gap: 6px; font-weight: 600; padding: 2px 10px; border-radius: 999px; background: #dcfce7; color: #166534; }
.ppa-strip .pill::before { content: ''; width: 8px; height: 8px; border-radius: 50%; background: #16a34a; }
.ppa-strip .pill.off { background: #fee2e2; color: #991b1b; } .ppa-strip .pill.off::before { background: #dc2626; }
.ppa-strip .spacer { flex: 1; }
.ppa-strip b { color: var(--color-text, #1e293b); }
.ppa-body { padding: 18px 22px 22px; overflow: auto; max-height: calc(var(--vhfix, 100vh) - 190px); }
.ppa-grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 22px; align-items: start; }
@media (max-width: 900px) { .ppa-grid { grid-template-columns: 1fr; } }
.ppa-col { display: flex; flex-direction: column; gap: 16px; min-width: 0; }
.ppa-card { background: var(--card-bg, #fff); border: 1px solid var(--hairline); border-radius: 12px; padding: 14px 16px 16px; box-shadow: 0 1px 2px rgba(0,0,0,.04); }
.ppa-card-h { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; }
.ppa-card-h h3 { margin: 0; font-size: .95rem; font-weight: 700; color: var(--color-primary, #1E3A5F); flex: 1; }
.ppa-card-h .sub { font-size: .8rem; color: var(--color-text-muted, #64748b); }
.ppa-fold > summary { list-style: none; cursor: pointer; display: flex; align-items: center; gap: 8px; margin: 0; }
.ppa-fold > summary::-webkit-details-marker { display: none; }
.ppa-fold > summary .ppa-chev { margin-left: auto; color: var(--color-text-muted, #94a3b8); font-size: .8rem; transition: transform .15s; }
.ppa-fold[open] > summary .ppa-chev { transform: rotate(180deg); }
.ppa-fold[open] > summary { margin-bottom: 10px; }
.ppa-fold > summary:hover h3 { text-decoration: underline; text-decoration-color: var(--brand-gold, #CC9500); }
.ppa-count { font-size: .75rem; font-weight: 600; background: var(--color-bg-subtle, #f1f5f9); color: var(--color-text-muted, #64748b); padding: 1px 8px; border-radius: 999px; }
.ppa-intro { width: 100%; box-sizing: border-box; min-height: 64px; resize: vertical; font: inherit; font-size: .92rem; padding: 8px 10px; border: 1px solid var(--hairline); border-radius: 8px; background: var(--input-bg, #fff); color: inherit; }
.ppa-intro:focus { outline: none; border-color: var(--brand-gold, #CC9500); box-shadow: 0 0 0 3px rgba(204,149,0,.15); }

/* Stück-Auswahl (Dropdown) */
.ppa-pick { position: relative; margin-bottom: 10px; }
.ppa-pick-box { display: flex; align-items: center; gap: 8px; border: 1px solid var(--hairline); border-radius: 10px; background: var(--input-bg, #fff); padding: 0 10px 0 12px; min-height: 42px; transition: box-shadow .15s, border-color .15s; }
.ppa-pick-box:focus-within, .ppa-pick.open .ppa-pick-box { border-color: var(--brand-gold, #CC9500); box-shadow: 0 0 0 3px rgba(204,149,0,.15); }
.ppa-pick.open .ppa-pick-box { border-bottom-left-radius: 0; border-bottom-right-radius: 0; }
.ppa-pick-ic { color: var(--color-text-muted, #94a3b8); font-size: .95rem; }
.ppa-pick-box input { flex: 1; min-width: 0; border: 0; outline: none; background: transparent; font: inherit; font-size: .95rem; padding: 9px 0; color: inherit; }
.ppa-pick-box input::-webkit-search-cancel-button { display: none; }
.ppa-pick-clear { background: none; border: 0; cursor: pointer; color: var(--color-text-muted, #94a3b8); font-size: 1.1rem; line-height: 1; padding: 4px; }
.ppa-pick-clear:hover { color: var(--color-text, #1e293b); }
.ppa-pick-chev { color: var(--color-text-muted, #94a3b8); font-size: .8rem; transition: transform .15s; cursor: pointer; padding: 4px; }
.ppa-pick.open .ppa-pick-chev { transform: rotate(180deg); }
.ppa-pick-menu { position: absolute; left: 0; right: 0; top: 100%; z-index: 20; background: var(--card-bg, #fff); border: 1px solid var(--brand-gold, #CC9500); border-top: 0; border-radius: 0 0 10px 10px; box-shadow: 0 14px 30px rgba(0,0,0,.14); max-height: 360px; overflow: auto; }
.ppa-pick-head { font-size: .72rem; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; color: var(--color-text-muted, #64748b); padding: 8px 12px 4px; display: flex; justify-content: space-between; gap: 8px; }
.ppa-pick-head span:last-child { font-weight: 500; letter-spacing: 0; text-transform: none; }
.ppa-opt { display: grid; grid-template-columns: 1fr auto auto; gap: 4px 12px; align-items: center; padding: 8px 12px; cursor: pointer; border-top: 1px solid var(--hairline); font-size: .9rem; }
.ppa-opt:first-of-type { border-top: 0; }
.ppa-opt:hover, .ppa-opt.active { background: #fdf6e3; }
.ppa-opt .t { min-width: 0; }
.ppa-opt .t b { display: block; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ppa-opt .t small { color: var(--color-text-muted, #64748b); display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ppa-opt .add { font-size: .78rem; font-weight: 700; color: var(--color-primary, #1E3A5F); border: 1px solid var(--color-primary, #1E3A5F); border-radius: 999px; padding: 3px 10px; white-space: nowrap; }
.ppa-opt:hover .add, .ppa-opt.active .add { background: var(--color-primary, #1E3A5F); color: #fff; }
.ppa-opt.have { cursor: default; opacity: .6; }
.ppa-opt.have:hover, .ppa-opt.have.active { background: transparent; }
.ppa-opt.have .add { color: #166534; border-color: transparent; background: #dcfce7; }
.ppa-opt.have:hover .add, .ppa-opt.have.active .add { background: #dcfce7; color: #166534; }
.ppa-opt.msg { grid-template-columns: 1fr; cursor: default; color: var(--color-text-muted, #64748b); padding: 12px; }
.ppa-opt.msg:hover { background: transparent; }
.ppa-badges { display: flex; gap: 4px; font-size: .72rem; color: var(--color-text-muted, #64748b); white-space: nowrap; }
.ppa-badges span { background: var(--color-bg-subtle, #f1f5f9); border-radius: 8px; padding: 1px 6px; }
.ppa-badges span.none { opacity: .45; }

/* Archiv-Liste */
.ppa-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.ppa-item { display: grid; grid-template-columns: minmax(0, 1fr) auto auto; gap: 4px 10px; align-items: center; padding: 8px 12px 10px 14px; border: 1px solid var(--hairline); border-radius: 10px; background: var(--card-bg, #fff); }
.ppa-item:hover { border-color: #e2d4a8; }
.ppa-item .t { min-width: 0; }
.ppa-item .t { display: flex; align-items: baseline; gap: 6px; flex-wrap: wrap; }
.ppa-item .t b { font-weight: 600; }
.ppa-item .t small { color: var(--color-text-muted, #64748b); white-space: nowrap; }
.ppa-item textarea { grid-column: 1 / -1; width: 100%; box-sizing: border-box; min-height: 30px; resize: vertical; font: inherit; font-size: .85rem; padding: 4px 8px; border: 1px dashed var(--hairline); border-radius: 6px; background: transparent; color: inherit; }
.ppa-item textarea:focus { outline: none; border-style: solid; border-color: var(--brand-gold, #CC9500); background: var(--input-bg, #fff); }
.ppa-auto { font-size: .72rem; font-weight: 600; color: #92400e; background: #fef3c7; border-radius: 999px; padding: 2px 8px; white-space: nowrap; }
.ppa-rm { background: none; border: 0; cursor: pointer; color: var(--color-text-muted, #94a3b8); font-size: 1.1rem; line-height: 1; padding: 0 2px; }
.ppa-rm:hover { color: #b91c1c; }

/* Diese Woche */
.ppa-week { border: 1px solid var(--hairline); border-radius: 10px; padding: 10px 12px; background: var(--color-bg-subtle, #f7f7fa); }
.ppa-week + .ppa-week { margin-top: 8px; }
.ppa-week h4 { margin: 0 0 2px; font-size: .92rem; display: flex; gap: 8px; align-items: baseline; }
.ppa-week h4 .k { font-size: .7rem; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; color: var(--brand-gold, #CC9500); }
.ppa-week ul { margin: 6px 0 0; padding-left: 18px; font-size: .88rem; }
.ppa-week li { margin: 2px 0; }
.ppa-week li small { color: var(--color-text-muted, #64748b); }
.ppa-week .muted { color: var(--color-text-muted, #64748b); font-size: .85rem; }
.ppa-week .warn { color: #b45309; font-size: .85rem; }

/* Statistik */
.ppa-stats { max-height: 420px; overflow: auto; border: 1px solid var(--hairline); border-radius: 8px; }
.ppa-stats table { width: 100%; table-layout: fixed; border-collapse: collapse; font-size: .85rem; }
.ppa-stats col.c1 { width: 32%; } .ppa-stats col.c2 { width: 27%; } .ppa-stats col.c3 { width: 24%; } .ppa-stats col.c4 { width: 17%; }
.ppa-stats td { overflow-wrap: anywhere; }
.ppa-stats th, .ppa-stats td { text-align: left; padding: 6px 8px; border-bottom: 1px solid var(--hairline); vertical-align: top; }
.ppa-stats th { position: sticky; top: 0; background: var(--card-bg, #fff); font-size: .7rem; text-transform: uppercase; letter-spacing: .06em; color: var(--color-text-muted, #64748b); }
.ppa-stats tr:last-child td { border-bottom: 0; }
.ppa-stats td.no { color: #b45309; }
.ppa-stats td.ok { color: #047857; }
.ppa-guest { display: inline-block; margin-left: 4px; padding: 0 6px; border-radius: 999px; font-size: .68rem; font-weight: 600; color: #64748b; background: rgba(100,116,139,.12); }
.ppa-stats tr.hit { cursor: pointer; }
.ppa-stats tr.hit:hover td { background: #fdf6e3; }
.ppa-hits { font-size: .8rem; color: var(--color-text-muted, #64748b); padding: 4px 6px 8px 24px; margin: 0; }
.ppa-hits li { margin: 2px 0; }
.ppa-empty { color: var(--color-text-muted, #64748b); padding: 10px 4px; font-size: .9rem; }
.ppa-hint { font-size: .82rem; color: var(--color-text-muted, #64748b); margin-top: 8px; line-height: 1.45; }
.ppa-hint code { background: var(--color-bg-subtle, #f1f5f9); padding: 1px 5px; border-radius: 4px; }
`;
    document.head.appendChild(s);
}

const kindIcon = (k) => ({ Mass: '⛪', Rehearsal: '🎵', Concert: '🎻', Funeral: '⚱️', Wedding: '💒' })[k] || '📅';

const badges = (w) => `<span class="ppa-badges">
    <span class="${w.scores ? '' : 'none'}" title="Score PDFs">📄 ${w.scores}</span>
    <span class="${w.audio ? '' : 'none'}" title="Recordings">🎧 ${w.audio}</span>
    <span class="${w.videos ? '' : 'none'}" title="Videos / links">▶ ${w.videos}</span></span>`;

/**
 * Übungsseite eines Chors öffnen.
 * @param {{id:string|number, Name?:string}} choir
 */
export async function openPracticePage(choir) {
    ensureStyles();
    const choirName = choir.Name || choir.name || 'Choir';
    const el = document.createElement('div');
    el.className = 'mm-modal ppa-modal';
    el.innerHTML = `<div class="ppa-head"><h2>🎵 Practice page <small>· ${esc(choirName)}</small></h2>
        <button type="button" class="ppa-hb" data-act="preview" title="Open the page as members see it (2-hour preview link)">👁 Preview</button>
        <button type="button" class="ppa-hb primary" data-act="email" title="Email every member their personal link">✉ Email link</button>
        <button type="button" class="ppa-x" aria-label="Close">×</button></div>
        <div class="ppa-strip" id="ppaStrip"></div>
        <div class="ppa-body">Loading…</div>`;
    document.body.appendChild(el);
    const onDocClick = (e) => { if (!e.target.closest('.ppa-pick')) closeMenu(); };
    document.addEventListener('mousedown', onDocClick, true);
    const close = () => { document.removeEventListener('mousedown', onDocClick, true); try { modalManager.close(el); } catch { /* zu */ } el.remove(); };
    modalManager.open(el, { closeOnEsc: true, closeOnBackdrop: true, onClose: () => { document.removeEventListener('mousedown', onDocClick, true); el.remove(); } });
    el.querySelector('.ppa-x').onclick = close;
    const body = el.querySelector('.ppa-body');
    const strip = el.querySelector('#ppaStrip');
    const choirId = String(choir.id);
    let data = null;
    let pick = null;   // { wrap, input, menu, works, words, active }

    async function load() {
        try { data = await api({ choir: choirId }); } catch (e) { body.textContent = 'Could not load: ' + e.message; return; }
        render();
    }

    function weekHtml(kicker, s, emptyText, folderOnly = false) {
        if (!s) return `<div class="ppa-week"><h4><span class="k">${kicker}</span></h4><div class="muted">${emptyText}</div></div>`;
        const head = `<h4><span class="k">${kicker}</span>${esc(day(s.date))}${s.time ? ' · ' + esc(s.time) : ''}</h4><div class="muted">${esc(s.title)}</div>`;
        if (folderOnly) return `<div class="ppa-week">${head}
            <div class="${s.folder ? 'muted' : 'warn'}">${s.folder ? '📁 Choir folder PDF is on the page' : '⚠ No choir folder PDF yet — generate the Choir folder for this Mass, otherwise members see nothing here'}</div></div>`;
        return `<div class="ppa-week">${head}
            ${s.pieces.length ? `<ul>${s.pieces.map(p => `<li>${p.slot ? `<small>${esc(p.slot)}:</small> ` : ''}${esc(p.title)}${p.composer ? ` <small>· ${esc(p.composer)}</small>` : ''}${p.media ? '' : ' <small title="No files">⚠ no files</small>'}</li>`).join('')}</ul>`
                : '<div class="muted">No pieces planned yet.</div>'}${s.folder ? '<div class="muted" style="margin-top:4px">📁 Service music folder is on the page</div>' : ''}</div>`;
    }

    function statsHtml() {
        const { links } = data.stats;
        // Mitglieder, dann Gäste (Aushilfen mit Link auf diesen Chor, api/practice-lib.php ppStats)
        const members = [...data.members, ...(data.guests || []).map(g => ({ ...g, guest: true }))];
        if (!members.length) return '<div class="ppa-empty">No active members with email.</div>';
        const latest = new Map();
        for (const l of links) if (!latest.has(String(l.BenutzerID))) latest.set(String(l.BenutzerID), l);
        const rows = members.map(m => {
            const l = latest.get(String(m.id));
            const who = `${esc(m.name)}${m.guest ? ' <span class="ppa-guest">guest</span>' : ''}`;
            if (!l) return `<tr><td>${who}</td><td class="no" colspan="3">no link sent yet</td></tr>`;
            const opened = Number(l.UseCount) > 0;
            return `<tr class="hit" data-link="${l.id}" title="Show details"><td>${who}</td><td>${esc(when(l.IssuedAt))}</td>
                <td class="${opened ? 'ok' : 'no'}">${opened ? `✓ ${l.UseCount}× · last ${esc(when(l.LastUsedAt))}` : 'not opened'}</td>
                <td>${Number(l.Downloads) ? `${l.Downloads} file${Number(l.Downloads) === 1 ? '' : 's'}` : '–'}${Number(l.Devices) > 1 ? ` · ${l.Devices} devices` : ''}</td></tr>`;
        });
        return `<div class="ppa-stats"><table><colgroup><col class="c1"><col class="c2"><col class="c3"><col class="c4"></colgroup><thead><tr><th>Member</th><th>Last link sent</th><th>Opened</th><th>Files</th></tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
    }

    /** Kurzfassung für die zugeklappte Karte */
    function openedSummary() {
        const latest = new Map();
        for (const l of data.stats.links) if (!latest.has(String(l.BenutzerID))) latest.set(String(l.BenutzerID), l);
        if (!latest.size) return 'members · no link sent yet · click to see names';
        const opened = [...latest.values()].filter(l => Number(l.UseCount) > 0).length;
        return `members · ${opened} of ${latest.size} opened their last link · click to see names`;
    }

    function mailingsHtml() {
        const batches = new Map();
        for (const l of data.stats.links) { const k = String(l.IssuedAt).slice(0, 10); const b = batches.get(k) || { sent: 0, opened: 0 }; b.sent++; if (Number(l.UseCount) > 0) b.opened++; batches.set(k, b); }
        const hist = [...batches].slice(0, 6).map(([d, b]) => `${esc(formatDay(d))}: ${b.opened}/${b.sent} opened`).join(' · ');
        return hist ? `<div class="ppa-hint">Mailings (last 8 weeks): ${hist}</div>` : '';
    }

    let foldOpen = false;   // Mitgliederliste zugeklappt, Zustand überlebt ein Neu-Laden
    function render() {
        strip.innerHTML = `<span class="pill${data.enabled ? '' : ' off'}">${data.enabled ? 'Page is on' : 'Page is off'}</span>
            <span>Switch it in the choir's <b>Edit</b> dialog (“Practice page for members”)</span>
            <span class="spacer"></span>
            <span>Links sent now are valid until <b>${esc(when(data.expiryPreview))}</b></span>`;
        body.innerHTML = `
        <div class="ppa-grid">
          <div class="ppa-col">
            <div class="ppa-card">
              <div class="ppa-card-h"><h3>🗂 Practice archive</h3><span class="ppa-count" id="ppaCount">${data.archive.length}</span><span class="sub">next two months from the schedule, plus your own picks</span></div>
              <div class="ppa-pick" id="ppaPick">
                <div class="ppa-pick-box"><span class="ppa-pick-ic">🔍</span>
                  <input type="search" id="ppaSearch" placeholder="Add a piece · title, composer or both, e.g. “forrest child”" autocomplete="off" spellcheck="false" aria-haspopup="listbox" aria-expanded="false">
                  <button type="button" class="ppa-pick-clear" id="ppaClear" hidden aria-label="Clear">×</button>
                  <span class="ppa-pick-chev" id="ppaChev" title="Show recently rehearsed pieces">▼</span></div>
                <div class="ppa-pick-menu" id="ppaResults" role="listbox" hidden></div>
              </div>
              <ul class="ppa-list" id="ppaArchive">${archiveHtml()}</ul>
            </div>
          </div>
          <div class="ppa-col">
            <div class="ppa-card">
              <div class="ppa-card-h"><h3>📅 This week on the page</h3><span class="sub">from the schedule</span></div>
              ${weekHtml('Next Mass', data.service, 'No upcoming Mass for this choir.', true)}
              ${weekHtml('Next rehearsal', data.rehearsal, 'No upcoming rehearsal for this choir.')}
            </div>
            <div class="ppa-card">
              <div class="ppa-card-h"><h3>💬 Welcome text</h3><span class="sub">optional · shown at the top of the page</span></div>
              <textarea class="ppa-intro" id="ppaIntro" placeholder="A short note for the singers, e.g. what to focus on this week…">${esc(data.intro)}</textarea>
            </div>
            <details class="ppa-card ppa-fold" id="ppaFold">
              <summary class="ppa-card-h"><h3>👀 Who opened their page</h3><span class="ppa-count">${data.members.length + (data.guests || []).length}</span><span class="sub">${openedSummary()}</span><span class="ppa-chev">▼</span></summary>
              <div id="ppaStats">${statsHtml()}</div>
              ${mailingsHtml()}
            </details>
            <div class="ppa-card">
              <div class="ppa-hint" style="margin-top:0">Each member gets a personal link. Put <code>{PracticeTracks}</code> anywhere in an email (also in the automation drafts) and every recipient receives their own link, valid until the end of the next rehearsal.</div>
            </div>
          </div>
        </div>`;
        const fold = body.querySelector('#ppaFold');
        fold.open = foldOpen;
        fold.addEventListener('toggle', () => { foldOpen = fold.open; });
        bind();
    }

    function archiveHtml() {
        if (!data.archive.length) return '<li class="ppa-empty">Nothing here yet. Pieces from this choir\'s Masses, concerts and rehearsals in the next two months appear automatically; pick more above.</li>';
        return data.archive.map(a => `<li class="ppa-item" data-id="${a.id || ''}" data-work="${a.workId}">
            <span class="t"><b>${esc(a.title)}</b>${a.composer ? `<small>· ${esc(a.composer)}</small>` : ''}${a.tagDate ? `<span class="ppa-auto" title="Next Mass or concert with this piece (rehearsals are not shown)">${kindIcon(a.tagKind)} ${esc(a.tagKind)} · ${esc(day(a.tagDate))}</span>` : ''}</span>
            ${badges(a)}
            ${a.auto ? '<span></span>' : '<button type="button" class="ppa-rm" title="Remove from archive">×</button>'}
        </li>`).join('');
    }

    function refreshArchive() {
        body.querySelector('#ppaArchive').innerHTML = archiveHtml();
        body.querySelector('#ppaCount').textContent = data.archive.length;
        if (pick && !pick.menu.hidden) renderMenu();
    }

    let saveTimer = null;
    async function saveSettings() {
        try {
            await api(null, { action: 'settings', choir: choirId, enabled: data.enabled, intro: body.querySelector('#ppaIntro').value });
        } catch (e) { notify.error('Could not save: ' + e.message); }
    }

    // ───────── Stück-Auswahl ─────────
    function closeMenu() {
        if (!pick || pick.menu.hidden) return;
        pick.menu.hidden = true;
        pick.wrap.classList.remove('open');
        pick.input.setAttribute('aria-expanded', 'false');
    }

    function renderMenu() {
        const { menu, works, words, label } = pick;
        const have = new Set(data.archive.map(a => a.workId));
        if (!works.length) {
            menu.innerHTML = `<div class="ppa-opt msg">${words.length ? 'No piece matches all of these words.' : 'No recent pieces for this choir — type to search the whole archive.'}</div>`;
        } else {
            menu.innerHTML = `<div class="ppa-pick-head"><span>${esc(label)}</span><span>↑↓ choose · Enter adds · Esc closes</span></div>` + works.map((w, i) => {
                const inArch = have.has(w.id);
                const meta = [w.composer, w.voicing, w.hymnNumber ? '#' + w.hymnNumber : ''].filter(Boolean).join(' · ');
                return `<div class="ppa-opt${inArch ? ' have' : ''}${i === pick.active ? ' active' : ''}" data-work="${w.id}" data-i="${i}" role="option" aria-selected="${i === pick.active}">
                    <span class="t"><b>${mark(w.title, words)}</b><small>${mark(meta, words)}</small></span>${badges(w)}
                    <span class="add">${inArch ? '✓ In archive' : '+ Add'}</span></div>`;
            }).join('');
        }
        menu.hidden = false;
        pick.wrap.classList.add('open');
        pick.input.setAttribute('aria-expanded', 'true');
    }

    let searchSeq = 0;
    async function runSearch() {
        const q = pick.input.value.trim();
        const seq = ++searchSeq;
        try {
            const d = await api({ search: q, choir: choirId });
            if (seq !== searchSeq) return;   // überholt
            pick.works = d.works || [];
            pick.words = q ? (d.words || normalizeText(q).split(' ').filter(Boolean)) : [];
            pick.label = d.label || 'Search results';
            pick.active = pick.works.findIndex(w => !data.archive.some(a => a.workId === w.id));
            renderMenu();
        } catch (e) { notify.error(e.message); }
    }

    async function addWork(workId) {
        const w = pick.works.find(x => x.id === Number(workId));
        if (!w || data.archive.some(a => a.workId === w.id)) return;
        try {
            const d = await api(null, { action: 'add', choir: choirId, work: w.id, note: '' });
            data.archive = d.archive;
            refreshArchive();
            notify.success(`Added “${w.title}” to the practice archive`);
            // Nächstes noch nicht aufgenommenes Stück vorwählen
            const next = pick.works.findIndex((x, i) => i > pick.works.indexOf(w) && !data.archive.some(a => a.workId === x.id));
            pick.active = next >= 0 ? next : pick.works.findIndex(x => !data.archive.some(a => a.workId === x.id));
            renderMenu();
            pick.input.focus();
        } catch (err) { notify.error('Could not add: ' + err.message); }
    }

    function moveActive(delta) {
        const n = pick.works.length;
        if (!n) return;
        let i = pick.active < 0 ? (delta > 0 ? -1 : n) : pick.active;
        for (let k = 0; k < n; k++) {
            i = (i + delta + n) % n;
            if (!data.archive.some(a => a.workId === pick.works[i].id)) break;
        }
        pick.active = i;
        renderMenu();
        pick.menu.querySelector('.ppa-opt.active')?.scrollIntoView({ block: 'nearest' });
    }

    function bind() {
        body.querySelector('#ppaIntro').oninput = () => { clearTimeout(saveTimer); saveTimer = setTimeout(saveSettings, 600); };

        const wrap = body.querySelector('#ppaPick');
        const input = body.querySelector('#ppaSearch');
        const menu = body.querySelector('#ppaResults');
        const clear = body.querySelector('#ppaClear');
        pick = { wrap, input, menu, works: [], words: [], label: '', active: -1 };
        let t = null;
        input.oninput = () => {
            clear.hidden = input.value === '';
            clearTimeout(t);
            t = setTimeout(runSearch, 220);
        };
        input.onfocus = () => { if (menu.hidden) runSearch(); };
        input.onclick = () => { if (menu.hidden) runSearch(); };
        body.querySelector('#ppaChev').onclick = () => { if (menu.hidden) { input.focus(); runSearch(); } else closeMenu(); };
        clear.onclick = () => { input.value = ''; clear.hidden = true; input.focus(); runSearch(); };
        input.onkeydown = (e) => {
            if (e.key === 'Escape') { if (!menu.hidden) { closeMenu(); e.stopPropagation(); } return; }
            if (e.key === 'ArrowDown') { e.preventDefault(); if (menu.hidden) runSearch(); else moveActive(1); return; }
            if (e.key === 'ArrowUp') { e.preventDefault(); if (!menu.hidden) moveActive(-1); return; }
            if (e.key === 'Enter') {
                e.preventDefault();
                if (menu.hidden) { runSearch(); return; }
                const w = pick.works[pick.active];
                if (w) addWork(w.id);
            }
        };
        menu.onmousedown = (e) => e.preventDefault();   // Fokus bleibt im Feld
        menu.onclick = (e) => {
            const r = e.target.closest('[data-work]');
            if (!r || r.classList.contains('have')) return;
            addWork(r.dataset.work);
        };
        menu.onmousemove = (e) => {
            const r = e.target.closest('[data-work]');
            if (!r || r.classList.contains('have') || Number(r.dataset.i) === pick.active) return;
            pick.active = Number(r.dataset.i);
            menu.querySelectorAll('.ppa-opt').forEach(o => o.classList.toggle('active', Number(o.dataset.i) === pick.active));
        };

        const list = body.querySelector('#ppaArchive');
        list.onclick = async (e) => {
            const li = e.target.closest('.ppa-item');
            if (!li) return;
            const id = Number(li.dataset.id);
            if (e.target.closest('.ppa-rm')) {
                const a = data.archive.find(x => x.id === id);
                if (!(await confirm({ title: 'Remove from archive', message: `Remove “${a?.title || 'this piece'}” from the practice archive?`, confirmText: 'Remove' }))) return;
                try {
                    const d = await api(null, { action: 'remove', id });
                    data.archive = d.archive; refreshArchive();
                } catch (err) { notify.error('Could not remove: ' + err.message); }
            }
        };
        list.addEventListener('change', async (e) => {
            const ta = e.target.closest('textarea'); const li = e.target.closest('.ppa-item');
            if (!ta || !li) return;
            const id = Number(li.dataset.id);
            const a = data.archive.find(x => x.workId === Number(li.dataset.work));
            if (a) a.note = ta.value;
            try {
                if (id) await api(null, { action: 'note', id, note: ta.value });
                else {   // automatisches Stück der nächsten Messe: Notiz legt die Zeile an
                    const d = await api(null, { action: 'add', choir: choirId, work: li.dataset.work, note: ta.value });
                    data.archive = d.archive;
                    li.dataset.id = data.archive.find(x => x.workId === Number(li.dataset.work))?.id || '';
                }
            } catch (err) { notify.error('Could not save note: ' + err.message); }
        });

        body.querySelector('#ppaStats').onclick = async (e) => {
            const tr = e.target.closest('tr.hit');
            if (!tr) return;
            const next = tr.nextElementSibling;
            if (next?.classList.contains('ppa-hits-row')) { next.remove(); return; }
            try {
                const d = await api({ hits: tr.dataset.link });
                const row = document.createElement('tr');
                row.className = 'ppa-hits-row';
                row.innerHTML = `<td colspan="4"><ul class="ppa-hits">${d.hits.length ? d.hits.map(h => `<li>${esc(when(h.At))} · ${esc(h.Action)}${h.Title ? ` · ${esc(h.Title)}` : ''}${h.Detail && !h.Title ? ` · ${esc(h.Detail)}` : ''} <span title="${esc(h.UserAgent || '')}">· ${esc(h.IP || '')}</span></li>`).join('') : '<li>No activity yet.</li>'}</ul></td>`;
                tr.after(row);
            } catch (err) { notify.error(err.message); }
        };
    }

    el.querySelector('[data-act="preview"]').onclick = async (e) => {
        const b = e.currentTarget; b.disabled = true;
        try {
            const d = await api(null, { action: 'preview', choir: choirId });
            window.open(d.url, '_blank', 'noopener');
        } catch (err) { notify.error('Could not create preview: ' + err.message); }
        b.disabled = false;
    };

    el.querySelector('[data-act="email"]').onclick = async () => {
        if (!data) return;
        const recipients = data.members.filter(m => m.email);
        if (!recipients.length) { notify.warning('No active members with an email address.'); return; }
        const { showEmailModal } = await import('/modale/Email.js');
        const reh = data.rehearsal ? `${day(data.rehearsal.date)}${data.rehearsal.time ? ', ' + data.rehearsal.time : ''}` : '';
        const svc = data.service ? `${day(data.service.date)}${data.service.time ? ', ' + data.service.time : ''}` : '';
        await showEmailModal({
            title: `🎵 Practice page — ${choirName}`,
            recipients,
            subject: `Practice page — ${choirName}${reh ? ' · rehearsal ' + reh : ''}`,
            bodyText: `<p>Dear ${esc(choirName)},</p>
<p>Here is your practice page with the music${reh ? ` for our rehearsal on <b>${esc(reh)}</b>` : ''}${svc ? ` and for Mass on <b>${esc(svc)}</b>` : ''}: scores, recordings and videos to prepare at home.</p>
<p>{PracticeTracks}</p>
<p>Happy practicing!</p>`,
            attachmentNote: '✉ Each member gets their own personal link in place of {PracticeTracks}.',
            onSent: () => setTimeout(load, 1500),
        });
    };

    await load();
}
