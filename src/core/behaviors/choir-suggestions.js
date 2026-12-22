/**
 * src/core/behaviors/choir-suggestions.js — Behavior "choir-suggestions".
 * Aus ModalBehaviors.js ausgelagert (Modal-Split #1). Registriert sich selbst.
 */
import { behaviorRegistry } from "/src/core/behavior-registry.js";
import { notify } from "/src/core/notifications.js";
import { logger } from "/src/core/logger.js";
import { escapeHtml } from "/src/core/utils.js";
import { formatDay } from "/src/core/parish-time.js";
import { deriveOccasionFromDate } from "/src/core/occasion-key.js";
import { getChoirIdsForService } from "/src/core/service-choirs.js";
import { onlyChoirIds } from "/src/core/group-type.js";
import { liturgicalDateOfRecord } from "/src/core/liturgical-date.js";
import { RITUALS, SVC_SCHOOL } from "/src/core/rituals.js";

// ============================================================
// CHOIR SUGGESTIONS — kuratierte Chorstücke für den Sonntag des Dienstes
// ============================================================
function injectChoirSuggCss() {
    if (document.getElementById('choir-sugg-css')) return;
    const s = document.createElement('style');
    s.id = 'choir-sugg-css';
    s.textContent = `
        /* Grid-Spalten + Sidebar hier injiziert (nicht in .css), damit sie nicht durch
           PWA-CSS-Caching veralten — laden immer frisch mit diesem JS-Modul. */
        .dynamic-layout-dialog .main-content-grid.cols-2 { grid-template-columns: 2.5fr 1.25fr 1.8fr !important; }
        /* Mess-Modal: so breit wie der Bildschirm zulaesst (bis 2200px), damit die Music Selection
           ohne Scrollen passt; ab sehr breiten Schirmen dreispaltig. */
        .dynamic-layout-dialog:has(.main-content-grid.cols-2) { left: 0 !important; right: 0 !important; margin-inline: auto !important;
            width: min(2400px, calc(100vw - 24px)) !important; max-width: calc(100vw - 24px) !important; }
        @media (min-width: 2100px) { .dynamic-layout-dialog .main-content-music .music-grid-flow.cols-2 { grid-template-columns: repeat(3, minmax(0, 1fr)) !important; } }
        /* Choir-Sidebar OHNE Readings (cols-1, z.B. Tenebrae): genauso breit wie bei den
           Mess-Modalen, damit die Kacheln nicht gequetscht sind (Music 2fr + Choir 1.8fr). */
        .dynamic-layout-dialog .main-content-grid.cols-1:has(.choir-sugg-sidebar) { grid-template-columns: 2fr 1.8fr !important; }
        .dynamic-layout-dialog:has(.main-content-grid.cols-1:has(.choir-sugg-sidebar)) { width: 1280px; max-width: 98vw; }
        .dynamic-layout-dialog .main-content-grid.cols-1.choir-collapsed:has(.choir-sugg-sidebar) { grid-template-columns: 2fr 40px !important; }
        .dynamic-layout-dialog:has(.main-content-grid.cols-1.choir-collapsed:has(.choir-sugg-sidebar)) { width: 820px !important; }
        @media (max-width: 768px) {
            .dynamic-layout-dialog .main-content-grid.cols-1:has(.choir-sugg-sidebar) { grid-template-columns: 1fr !important; }
            .dynamic-layout-dialog .main-content-grid.cols-2 { grid-template-columns: 1fr !important; }
            .choir-sugg-cards { grid-template-columns: 1fr !important; }
        }
        .dynamic-layout-dialog .choir-sugg-sidebar {
            background: #ffffff; border: 1px solid #e5e7eb; border-radius: 8px;
            padding: 14px 16px; align-self: start;
        }
        /* Music Selection „einhaken" wird per JS gemacht (pinMainContentMusic) — relative top-Offset.
           Hier nur Basis: oben ausgerichtet + relative (Bezug für das JS-top). */
        /* Music Selection klebt oben wie die Readings (sticky im scrollenden modal-bd) — nur die
           Chorvorschlaege scrollen, wenn ihre Liste laenger ist. */
        .dynamic-layout-dialog .main-content-grid .main-content-music { align-self: start !important; position: sticky !important; top: 0 !important; }
        /* Mess-Modal nutzt die Hoehe des Fensters */
        .dynamic-layout-dialog:has(.main-content-grid.cols-2) { top: 2vh !important; max-height: 96vh !important; }
        .choir-sugg { display: flex; flex-direction: column; gap: 8px; }
        /* Alle Chorstuecke gewaehlt → Vorschlaege weg, nur Hinweis (OLQA) */
        .choir-sugg-sidebar.cs-done:not(.wk-no-choir) > * { display: none !important; }
        .choir-sugg-sidebar.cs-done:not(.wk-no-choir)::before { content: "✓ All choir pieces are selected."; display: block;
            color: #15803d; font-size: .9rem; font-weight: 600; padding: 18px 6px; text-align: center; }
        .choir-sugg-cards { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
        .choir-sugg-title { cursor: pointer; user-select: none; display: flex; align-items: center; gap: 6px; }
        .choir-sugg-caret { font-size: 13px; transition: transform .15s; }
        /* collapsed: choir panel docks as a slim strip at the modal edge → keeps it compact */
        .dynamic-layout-dialog:has(.main-content-grid.cols-2.choir-collapsed) { width: 1180px !important; }
        .dynamic-layout-dialog .main-content-grid.cols-2.choir-collapsed { grid-template-columns: 2fr 1fr 40px !important; }
        .dynamic-layout-dialog .main-content-grid.choir-collapsed:not(.cols-2) { grid-template-columns: 2fr 40px !important; }
        .main-content-grid.choir-collapsed .choir-sugg-sidebar { padding: 12px 4px; }
        .main-content-grid.choir-collapsed .choir-sugg-sub,
        .main-content-grid.choir-collapsed .choir-sugg-cards,
        .main-content-grid.choir-collapsed .choir-sugg-empty { display: none; }
        .main-content-grid.choir-collapsed .choir-sugg-title { writing-mode: vertical-rl; gap: 8px; white-space: nowrap; justify-content: flex-start; }
        .main-content-grid.choir-collapsed .choir-sugg-caret { transform: rotate(180deg); }
        .choir-sugg-title { font-size: 13px; font-weight: 700; color: var(--brand-mid3); letter-spacing: .3px; }
        .choir-sugg-sub { font-size: 12px; color: #64748b; margin: -4px 0 2px; }
        .choir-sugg-grouplabel { grid-column: 1 / -1; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: .4px; color: #64748b; margin: 2px 0 -2px; }
        .choir-sugg-grouplabel-fav { color: #b78900; }
        .choir-sugg-card { border: 1px solid #e5e7eb; border-radius: 9px; padding: 9px 11px; background: rgba(0,0,0,0.04); cursor: pointer; transition: background .12s, border-color .12s, opacity .15s, transform .15s; }
        .choir-sugg-card:hover { background: rgb(var(--brand-rgb) / 0.10); border-color: #d8c178; }
        .choir-sugg-card[draggable="true"] { cursor: grab; }
        .choir-sugg-card[draggable="true"]:active { cursor: grabbing; }
        .choir-sugg-card.applied { opacity: .5; }
        .choir-sugg-card.rated-good { border-color: #86c794; background: rgba(34,160,70,0.08); }
        .choir-sugg-card.removing { opacity: 0; transform: translateX(12px); }
        .choir-sugg-row { display: flex; align-items: flex-start; gap: 8px; }
        .choir-sugg-main { flex: 1; min-width: 0; }
        .choir-sugg-name { font-weight: 600; font-size: 13px; color: #1e293b; }
        .choir-sugg-comp { font-size: 12px; color: #64748b; }
        .choir-sugg-reason { font-size: 12px; color: #475569; font-style: italic; margin-top: 4px; }
        .choir-sugg-meta { font-size: 11px; color: #64748b; margin-top: 3px; }
        .choir-sugg-controls { flex-shrink: 0; display: flex; flex-direction: column; align-items: center; gap: 3px; }
        .choir-sugg-actions { display: flex; flex-direction: column; align-items: center; gap: 3px; }
        .choir-sugg-drag { color: #b7a05a; font-size: 15px; line-height: 1; padding: 1px; cursor: grab; user-select: none; }
        .choir-sugg-up, .choir-sugg-down { background: none; border: none; padding: 1px 3px; font-size: 13px; line-height: 1; cursor: pointer; border-radius: 5px; opacity: .55; transition: opacity .12s, background .12s; }
        .choir-sugg-up:hover, .choir-sugg-down:hover { opacity: 1; background: rgba(0,0,0,0.06); }
        .choir-sugg-up.active { opacity: 1; background: rgba(34,160,70,0.18); }
        .choir-sugg-eye { background: none; border: none; padding: 1px 3px; font-size: 14px; line-height: 1; cursor: pointer; border-radius: 5px; opacity: .55; transition: opacity .12s, background .12s; }
        .choir-sugg-eye:hover { opacity: 1; background: rgba(0,0,0,0.06); }
        .choir-sugg-empty { font-size: 12px; color: #64748b; padding: 4px 0; }
        /* Sammelband-Karte: bündelt die empfohlenen Stücke eines Bandes, Klick klappt sie auf. */
        .choir-sugg-collection { grid-column: 1 / -1; border: 1px solid #e5e7eb; border-radius: 9px; background: rgba(0,0,0,0.03); overflow: hidden; }
        .choir-sugg-collection.has-fav { border-color: var(--brand-mid3); }
        .choir-sugg-collection-head { display: flex; align-items: center; gap: 8px; padding: 9px 11px; cursor: pointer; user-select: none; }
        .choir-sugg-collection-head:hover { background: rgba(0,0,0,0.04); }
        .choir-sugg-collection-caret { font-size: 13px; color: #64748b; transition: transform .15s; }
        .choir-sugg-collection.expanded .choir-sugg-collection-caret { transform: rotate(90deg); }
        .choir-sugg-collection-icon { font-size: 14px; }
        .choir-sugg-collection-name { flex: 1; min-width: 0; font-weight: 700; font-size: 13px; color: #1e293b; }
        .choir-sugg-collection-count { flex-shrink: 0; font-size: 11px; font-weight: 700; color: #64748b; background: rgba(0,0,0,0.07); border-radius: 10px; padding: 1px 8px; }
        .choir-sugg-collection-body { display: none; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; padding: 0 8px 8px; }
        .choir-sugg-collection.expanded .choir-sugg-collection-body { display: grid; }
    `;
    document.head.appendChild(s);
}

// Music Selection beim Scrollen „einhaken": Die Spalte scrollt mit dem Body, bis ihre UNTERKANTE
// den sichtbaren Body-Boden erreicht — dann bleibt sie dort stehen (nur Choir Suggestions scrollt
// weiter), bis der Grid-Boden erreicht ist. CSS-sticky kann das auf einer oben ausgerichteten
// Grid-Spalte nicht (bottom:0 rollt raus, top:0 macht die Unterkante unerreichbar), daher hier per
// relative top-Offset. RELATIVE (nicht transform!), damit die position:fixed-Dropdowns korrekt bleiben.
function pinMainContentMusic(dlg) {
    return;   // ersetzt durch position: sticky (CSS oben) — Music Selection bleibt fest stehen
    const bd = dlg.querySelector('.modal-bd');
    const music = dlg.querySelector('.main-content-music');
    const grid = dlg.querySelector('.main-content-grid');
    if (!bd || !music || !grid || music._pinHooked) return;
    music._pinHooked = true;
    music.style.position = 'relative';
    let raf = 0;
    const update = () => {
        raf = 0;
        music.style.top = '0px';                         // erst Naturzustand messen
        const bdR = bd.getBoundingClientRect();
        const mR = music.getBoundingClientRect();
        const gridBottom = grid.getBoundingClientRect().bottom;
        // A = soviel runterschieben, damit die Unterkante am Body-Boden klebt.
        // B = soviel ist die Oberkante schon über den sichtbaren Rand gescrollt.
        // shift = min(A, B): passt Music ins Fenster (M<=V) → bleibt OBEN fixiert (kein Float);
        //         ist sie höher (M>V) → Unterkante hakt am Body-Boden ein (Rest oben gescrollt).
        const A = bdR.bottom - mR.bottom;
        const B = bdR.top - mR.top;
        let shift = Math.min(A, B);
        shift = Math.min(shift, gridBottom - mR.bottom);  // nie unter den Grid-Boden schieben
        if (shift > 0) music.style.top = shift + 'px';
    };
    const onScroll = () => { if (!raf) raf = requestAnimationFrame(update); };
    // Listener auf modal-bd (wird mit dem Modal weggeräumt → kein Leak). Resize ist hier selten.
    bd.addEventListener('scroll', onScroll, { passive: true });
    requestAnimationFrame(update);
}

let _choirSuggCollapsed = false;   // remembers collapsed state across re-renders / reopens

behaviorRegistry['choir-suggestions'] = {
    label: 'Choir Suggestions',
    description: 'Curated choir suggestions for the service\'s liturgical occasion (right column)',
    hasButton: false,
    defaultPosition: 'footer',
    async init(ctx) {
        const box = ctx.dlg.querySelector('[data-behavior="choir-suggestions"]');
        if (!box) return;
        // Nur-Lesen (z. B. Bulletin-Editor): keine Chorvorschläge, Spalte ganz weg (OLQA 07.10.2026)
        if (ctx.isViewOnly || ctx.dlg.classList.contains('is-view-only')) {
            const sb = box.closest('.choir-sugg-sidebar');
            if (sb) sb.style.display = 'none';
            box.closest('.main-content-grid')?.classList.remove('cols-2');
            box.innerHTML = '';
            box.dataset.csKey = '';
            return;
        }
        injectChoirSuggCss();
        pinMainContentMusic(ctx.dlg);   // Music Selection beim Scrollen am Body-Boden einhaken

        // Default collapse state: no Offertory field in this layout → collapsed. The choir's piece is
        // the Choir work in Offertory (one field for hymn tune or choir piece, since 29.09.2026).
        // OLQA: bei Chor-Messen immer ausgeklappt. Sind alle Chorstuecke belegt (Offertory und,
        // falls eingeblendet, Choir Anthem after Communion), statt der Vorschlaege nur ein Hinweis.
        const anthemSel = ctx.dlg.querySelector('.music-field-row[data-field="HymnOffertory"] select');
        _choirSuggCollapsed = !anthemSel;
        const pcaField = ctx.dlg.querySelector('[data-field="PostCommunionAnthem"]');
        const pcaSel = pcaField?.querySelector('select');
        const refreshDone = () => {
            const sidebar = box.closest('.choir-sugg-sidebar');
            if (!sidebar || !anthemSel) return;
            const pcaActive = !!pcaField && pcaField.style.display !== 'none';
            const done = !!anthemSel.value && (!pcaActive || !!pcaSel?.value);
            sidebar.classList.toggle('cs-done', done);
        };
        for (const el of [anthemSel, pcaSel]) {
            if (el && !el._choirSuggDoneHook) { el._choirSuggDoneHook = true; el.addEventListener('change', refreshDone); }
        }
        const pcaBtn = ctx.dlg.querySelector('.pca-add');
        if (pcaBtn && !pcaBtn._choirSuggDoneHook) { pcaBtn._choirSuggDoneHook = true; pcaBtn.addEventListener('click', () => setTimeout(refreshDone, 0)); }
        refreshDone();

        // Collapse/expand via the title; recomputed default applies on each render.
        const applyCollapse = () => {
            const grid = box.closest('.main-content-grid');
            grid?.classList.toggle('choir-collapsed', _choirSuggCollapsed);
            const t = box.querySelector('.choir-sugg-title');
            if (t) t.onclick = () => {
                _choirSuggCollapsed = !_choirSuggCollapsed;
                grid?.classList.toggle('choir-collapsed', _choirSuggCollapsed);
            };
        };

        // Kein Chor für diesen Dienst ausgewählt → keine Chorvorschläge.
        const { getChoirIdsForService } = await import('/src/core/service-choirs.js');
        // OLQA-Wochenende: Chor gehoert zur links gewaehlten Messe (dlg.dataset.wkMassId). Vorschlaege fuer
        // deren Chor; bei jeder Aenderung (Messe/Chor) neu. Das Modul bleibt immer stehen — ohne Chor zeigt
        // die Spalte ihren Hinweistext.
        const weekend = ctx.dlg.dataset.weekendNav === '1';
        // Ensembles zählen hier nicht: Chorvorschläge nur für echte Chöre
        const choirIds = onlyChoirIds(getChoirIdsForService(weekend ? (ctx.dlg.dataset.wkMassId || ctx.service.id) : ctx.service.id) || []);
        if (weekend) {
            const sb = box.closest('.choir-sugg-sidebar');
            if (sb) sb.style.display = '';
            box.closest('.main-content-grid')?.classList.add('cols-2');
            const key = choirIds.slice().sort().join(',');
            if (choirIds.length === 0) { box.innerHTML = ''; box.dataset.csKey = ''; return; }
            if (box.dataset.csKey === key && box.innerHTML.trim()) { applyCollapse(); refreshDone(); return; }   // gleiche Chöre → nichts neu laden
            box.dataset.csKey = key;
        }
        if (choirIds.length === 0) {
            const sb = box.closest('.choir-sugg-sidebar');
            if (sb) sb.style.display = 'none';
            box.closest('.main-content-grid')?.classList.remove('cols-2');
            box.innerHTML = '';
            return;
        }
        // One-&-Done-Chor (fixe Choir-ID 10): singt immer dasselbe kleine, mit einer Probe
        // machbare Kernrepertoire → zeige ALLE als OneAndDone markierten Chorwerke (unabhängig
        // vom Anlass, ohne 6-Monats-Sperre), mit „zuletzt gesungen".
        const CHOIR_ONE_AND_DONE = '10';
        const isOneAndDone = choirIds.includes(CHOIR_ONE_AND_DONE);

        // Sobald ein Chor gewählt ist, wird das Panel IMMER gezeigt — die Anlass-Auflösung
        // läuft server-seitig (resolveOccasionKey deckt benannte Feste wie Christ the King /
        // Christmas / Trinity ab, nicht nur nummerierte Sonntage). Daher hier NICHT mehr auf
        // einen ableitbaren Anlass prüfen und die Sidebar ausblenden.
        const datum = liturgicalDateOfRecord(ctx.record);   // Sa-Vorabendmesse → Sonntag
        const feast = ctx.getField(ctx.record, 'Feast') || '';
        // Manche Dienste lösen den Vorschlags-Anlass NICHT übers Datum/Feast auf, sondern fix
        // per Service-Typ: Wedding/Funeral übers LiturgicalYear-Flag; Tenebrae (Karmette, Typ 17)
        // hat keine eigenen kuratierten Werke und borgt sich das Good-Friday-Repertoire.
        const typCode = parseInt(ctx.getField(ctx.record, 'Auswahl'), 10);
        const FIXED_OCCASION_BY_TYPE = {
            ...Object.fromEntries(RITUALS.map(r => [r.serviceType, { occasionKey: r.key, label: r.label, cycle: null }])),
            [SVC_SCHOOL]: { occasionKey: 'LITYEAR/SCHOOL', label: 'School Service', cycle: null },
            17: { occasionKey: 'FEAST/GOOD_FRIDAY', label: 'Good Friday', cycle: null }
        };
        const fixed = FIXED_OCCASION_BY_TYPE[typCode] || null;
        // Lesejahr (cycle) für nummerierte Sonntage; bei benannten Festen in den Daten ohnehin NULL.
        const derived = (!fixed && datum) ? deriveOccasionFromDate(datum) : null;

        box.innerHTML = `<div class="choir-sugg-title"><span class="choir-sugg-caret">›</span>Choir Suggestions</div>
            <div class="choir-sugg-sub">${escapeHtml(fixed?.label || feast || '')}</div>
            <div class="choir-sugg-empty">Loading…</div>`;
        applyCollapse();

        // Query: Kasualien fix per occasion_key; sonst Feast-Text (autoritativ) + datums-abgeleiteter
        // occasion_key als Fallback. cycle aus der Datums-Ableitung.
        const params = new URLSearchParams({ date: datum || '', cycle: (fixed?.cycle ?? derived?.cycle) || '' });
        if (fixed) params.set('occasion', fixed.occasionKey);
        else {
            if (feast) params.set('feast', feast);
            if (derived) params.set('occasion', derived.occasionKey);
        }
        // One-&-Done-Chor → anlass-unabhängige Vollrepertoire-Ansicht (Server-Branch).
        if (isOneAndDone) params.set('oneanddone', '1');

        let items = [], label = fixed?.label || derived?.label || feast || '', respCycle = fixed?.cycle ?? derived?.cycle ?? null;
        let respOccasion = fixed?.occasionKey ?? derived?.occasionKey ?? null;   // resolved occasion_key für das 🚫 (Kalender-Link lösen)
        try {
            const res = await fetch(`/api/choir-suggestions.php?${params.toString()}`, { credentials: 'same-origin' });
            const data = await res.json().catch(() => ({}));
            if (!res.ok || data.error) throw new Error(data.error || `HTTP ${res.status}`);
            items = data.items || [];
            if (data.label) label = data.label;
            if (data.cycle) respCycle = data.cycle;
            if (data.occasion) respOccasion = data.occasion;
        } catch (e) {
            logger.error('[choir-suggestions]', e);
            box.querySelector('.choir-sugg-empty').textContent = 'Suggestions unavailable';
            return;
        }

        const head = isOneAndDone
            ? `<div class="choir-sugg-title"><span class="choir-sugg-caret">›</span>One &amp; Done Repertoire</div>
            <div class="choir-sugg-sub">All one-rehearsal pieces</div>`
            : `<div class="choir-sugg-title"><span class="choir-sugg-caret">›</span>Choir Suggestions</div>
            <div class="choir-sugg-sub">${escapeHtml(label)}${respCycle ? ` · Year ${respCycle}` : ''}</div>`;

        if (!items.length) {
            const emptyMsg = isOneAndDone
                ? 'No pieces marked “One &amp; Done” yet.'
                : 'No curated choir pieces for this Sunday.';
            box.innerHTML = head + `<div class="choir-sugg-empty">${emptyMsg}</div>`; applyCollapse(); return;
        }

        const renderCard = (it) => {
            const meta = [];
            if (it.last_used) meta.push(`last ${escapeHtml(formatDay(String(it.last_used).slice(0, 10)))}`);   // MAX(Datum): a day
            if (it.use_count) meta.push(`${it.use_count}×`);
            const drag = ctx.isViewOnly ? '' : ' draggable="true"';
            const hint = ctx.isViewOnly ? 'Click for details' : 'Click for details · drag onto a choir slot to add';
            const goodCls = it.rating === 'good' ? ' rated-good' : '';
            // 👁 immer (auch View-Only): öffnet die Noten-PDF des Werks.
            const eyeBtn = `<button type="button" class="choir-sugg-eye" title="Show sheet music (PDF)">👁</button>`;
            const actions = ctx.isViewOnly ? '' : `
                    <div class="choir-sugg-actions">
                        <span class="choir-sugg-drag" title="Drag onto a choir slot">⠿</span>
                        <button type="button" class="choir-sugg-up${it.rating === 'good' ? ' active' : ''}" title="Good">👍</button>
                        <button type="button" class="choir-sugg-down" title="Don't suggest again">👎</button>
                        <button type="button" class="choir-sugg-notfit" title="Doesn't fit this occasion — removes the liturgical calendar link for this occasion">🚫</button>
                    </div>`;
            return `<div class="choir-sugg-card${goodCls}"${drag} data-work="${it.work_id}" data-label="${escapeHtml(it.title || '')}" title="${hint}">
                <div class="choir-sugg-row">
                    <div class="choir-sugg-main">
                        <div class="choir-sugg-name">${escapeHtml(it.title || '')}</div>
                        ${it.composer ? `<div class="choir-sugg-comp">${escapeHtml(it.composer)}</div>` : ''}
                        ${it.reason ? `<div class="choir-sugg-reason">${escapeHtml(it.reason)}</div>` : ''}
                        ${meta.length ? `<div class="choir-sugg-meta">${meta.join(' · ')}</div>` : ''}
                    </div>
                    <div class="choir-sugg-controls">${eyeBtn}${actions}</div>
                </div>
            </div>`;
        };

        // Sammelband-Gruppierung: Stücke, die zu einem Sammelband gehören (collection_id),
        // werden NICHT einzeln gelistet, sondern unter EINER aufklappbaren Sammelband-Karte
        // gebündelt — Klick auf den Band zeigt die empfohlenen Stücke daraus.
        const standalone = items.filter(it => !it.collection_id);
        const byCollection = new Map();
        for (const it of items) {
            if (!it.collection_id) continue;
            if (!byCollection.has(it.collection_id)) {
                byCollection.set(it.collection_id, { id: it.collection_id, title: it.collection_title || 'Collection', items: [] });
            }
            byCollection.get(it.collection_id).items.push(it);
        }

        const renderCollection = (coll) => {
            const n = coll.items.length;
            const anyGood = coll.items.some(it => it.rating === 'good');
            return `<div class="choir-sugg-collection${anyGood ? ' has-fav' : ''}" data-collection="${coll.id}">
                <div class="choir-sugg-collection-head" title="Collection — click to show the ${n} suggested piece${n !== 1 ? 's' : ''}">
                    <span class="choir-sugg-collection-caret">›</span>
                    <span class="choir-sugg-collection-icon">📚</span>
                    <span class="choir-sugg-collection-name">${escapeHtml(coll.title)}</span>
                    <span class="choir-sugg-collection-count">${n}</span>
                </div>
                <div class="choir-sugg-collection-body">${coll.items.map(renderCard).join('')}</div>
            </div>`;
        };

        // Favourites (👍 „good") immer zuerst, dann übrige Einzelstücke, dann die Sammelbände.
        const favs = standalone.filter(it => it.rating === 'good');
        const rest = standalone.filter(it => it.rating !== 'good');
        const collectionsHtml = [...byCollection.values()].map(renderCollection).join('');
        let cardsHtml = '';
        if (favs.length) cardsHtml += `<div class="choir-sugg-grouplabel choir-sugg-grouplabel-fav">★ Favorites</div>` + favs.map(renderCard).join('');
        if (rest.length) cardsHtml += (favs.length ? `<div class="choir-sugg-grouplabel">More suggestions</div>` : '') + rest.map(renderCard).join('');
        if (collectionsHtml) cardsHtml += `<div class="choir-sugg-grouplabel">Collections</div>` + collectionsHtml;
        box.innerHTML = head + '<div class="choir-sugg-cards">' + cardsHtml + '</div>';
        applyCollapse();

        // Sammelband auf-/zuklappen (Stücke darin sind reguläre .choir-sugg-card → unten verdrahtet).
        box.querySelectorAll('.choir-sugg-collection-head').forEach(h => {
            h.addEventListener('click', () => h.closest('.choir-sugg-collection')?.classList.toggle('expanded'));
        });

        // 👍 an den Server (global pro Werk, Kurations-Marker in ChoirSuggestionFeedback).
        const _rateChoir = async (workId, rating) => {
            try {
                await fetch('/api/choir-feedback.php', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
                    body: JSON.stringify({ workId: Number(workId), rating })
                });
            } catch (e) { logger.error('[choir-suggestions] feedback', e); }
        };

        // 👎 = „schlecht" → einheitliches Werk-Flag (Works.Disliked). Eine Wahrheit pro Werk,
        // gilt überall (Archive, Service-Modal, Werk-Dialog, alle Vorschlags-Engines).
        const _setWorkDisliked = async (workId, disliked) => {
            try {
                await fetch('/api/work-disliked.php', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
                    body: JSON.stringify({ workId: Number(workId), disliked: !!disliked })
                });
            } catch (e) { logger.error('[choir-suggestions] disliked', e); }
        };

        // Karten-Interaktion: 👍/👎 (stopPropagation, damit der Detail-Klick nicht feuert),
        // sonst Klick auf die Karte → Werk-Detail-Modal (auch im View-Only-Modus).
        box.querySelectorAll('.choir-sugg-card').forEach(card => {
            const workId = card.dataset.work;

            // 👁 Noten-PDF öffnen (auch im View-Only-Modus).
            card.querySelector('.choir-sugg-eye')?.addEventListener('click', async (e) => {
                e.stopPropagation();
                if (!workId) return;
                try {
                    const { PdfPreviewSimple } = await import('/src/components/PdfPreviewSimple.js');
                    new PdfPreviewSimple().showForWork(workId, card.dataset.label || 'Sheet music');
                } catch (err) {
                    logger.error('[choir-suggestions] pdf preview failed', err);
                    notify.error('Could not open PDF');
                }
            });

            card.querySelector('.choir-sugg-down')?.addEventListener('click', (e) => {
                e.stopPropagation();
                _setWorkDisliked(workId, true);          // Werk global als „schlecht" markieren
                card.classList.add('removing');
                setTimeout(() => card.remove(), 180);   // sofort ausblenden; bleibt global weg
            });

            // 🚫 „Passt nicht zu diesem Anlass": Werk ist gut, gehört aber nicht hierher →
            // die WorkLiturgicalOccasion-Verknüpfung DIESES Anlasses lösen (bleibt bei allen
            // anderen Anlässen erhalten, anders als 👎). Sofort entfernen, kein Nachfragen.
            card.querySelector('.choir-sugg-notfit')?.addEventListener('click', async (e) => {
                e.stopPropagation();
                if (!workId || !respOccasion) { notify.error('No occasion resolved'); return; }
                card.classList.add('removing');   // optimistisch ausblenden
                const _rmTimer = setTimeout(() => card.remove(), 180);
                try {
                    const res = await fetch('/api/occasion-suggest.php', {
                        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
                        body: JSON.stringify({ action: 'unassign', work_id: Number(workId), occasion_key: respOccasion })
                    });
                    const d = await res.json().catch(() => ({}));
                    if (!res.ok || d.error) throw new Error(d.error || `HTTP ${res.status}`);
                } catch (err) {
                    logger.error('[choir-suggestions] unassign', err);
                    notify.error('Could not remove link');
                    clearTimeout(_rmTimer);              // Entfernen abbrechen …
                    card.classList.remove('removing');  // … und Karte wieder einblenden
                }
            });

            card.querySelector('.choir-sugg-up')?.addEventListener('click', (e) => {
                e.stopPropagation();
                const btn = e.currentTarget;
                const nowGood = !btn.classList.contains('active');
                btn.classList.toggle('active', nowGood);
                card.classList.toggle('rated-good', nowGood);
                _rateChoir(workId, nowGood ? 'good' : null);   // erneuter Klick = neutral
            });

            card.addEventListener('click', async () => {
                if (!workId) return;
                try {
                    const { showArchiveDetail, loadLayout } = await import('/src/core/ModalLayoutRenderer.js');
                    const layout = await loadLayout('archive-choir');   // Vorschläge sind ausschließlich Chor-Werke
                    if (!layout) { notify.error('Layout not found'); return; }
                    await showArchiveDetail(layout, workId);
                } catch (e) {
                    logger.error('[choir-suggestions] detail open failed', e);
                    notify.error('Could not open work details');
                }
            });
        });

        if (ctx.isViewOnly) return;

        // Drag&Drop: Karte auf einen Chor-Musik-Slot ziehen (wie der KI-Assistent).
        // Die Drop-Zonen sind zentral in ModalLayoutRenderer (installWorkSlotDropTargets) registriert.
        box.querySelectorAll('.choir-sugg-card[draggable="true"]').forEach(card => {
            card.addEventListener('dragstart', (ev) => {
                if (ev.target.closest('.choir-sugg-actions')) { ev.preventDefault(); return; }  // 👍/👎 nicht als Drag
                ev.dataTransfer.setData('text/x-church-work', JSON.stringify({ worksId: card.dataset.work, label: card.dataset.label || '' }));
                ev.dataTransfer.effectAllowed = 'copy';
                document.body.classList.add('ai-tunes-dragging');   // Slots als Drop-Zonen hervorheben
            });
            card.addEventListener('dragend', () => {
                document.body.classList.remove('ai-tunes-dragging');
                ctx.dlg.querySelectorAll('.ai-slot-drop-active').forEach(el => el.classList.remove('ai-slot-drop-active'));
            });
        });
    }
};
