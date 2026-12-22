/**
 * src/core/ModalTunesPanel.js — AI-Tunes-Vorschlags-Panel (Modal-Split #1).
 * Aus ModalLayoutRenderer.js ausgelagert. currentService als Live-Binding-
 * Import (nur gelesen). Entrypoint: showServiceTunesPanel(dlg).
 */
import { currentService, openWorkDetailById } from "/src/core/ModalLayoutRenderer.js";
import { isSentinelValue } from "/src/core/MusicFieldRegistry.js";
import { notify } from "/src/core/notifications.js";
import { logger } from "/src/core/logger.js";
import { modalManager, bindEscapeClose } from "/src/components/modal-manager.js";

function makeTunesPanelDraggable(panel, handle) {
    if (!handle) return;
    let startX = 0, startY = 0, startLeft = 0, startTop = 0, dragging = false;

    const onMove = (e) => {
        if (!dragging) return;
        const maxL = window.innerWidth  - panel.offsetWidth;
        const maxT = window.innerHeight - 40;   // Header sichtbar lassen
        const nl = Math.max(0, Math.min(startLeft + (e.clientX - startX), maxL));
        const nt = Math.max(0, Math.min(startTop  + (e.clientY - startY), maxT));
        panel.style.left = nl + 'px';
        panel.style.top  = nt + 'px';
    };
    const onUp = () => {
        dragging = false;
        document.removeEventListener('pointermove', onMove);
        document.removeEventListener('pointerup', onUp);
    };
    handle.addEventListener('pointerdown', (e) => {
        if (e.target.closest('.ai-tunes-close')) return;   // Schließen-Button nicht greifen
        const rect = panel.getBoundingClientRect();
        panel.style.left  = rect.left + 'px';
        panel.style.top   = rect.top + 'px';
        panel.style.right = 'auto';
        startX = e.clientX; startY = e.clientY;
        startLeft = rect.left; startTop = rect.top;
        dragging = true;
        document.addEventListener('pointermove', onMove);
        document.addEventListener('pointerup', onUp);
        e.preventDefault();
    });
}

// Bottom-right resize handle: widen / heighten the panel (left/top anchored while resizing).
function makeTunesPanelResizable(panel, handle) {
    if (!handle) return;
    let startX = 0, startY = 0, startW = 0, startH = 0, resizing = false;
    const onMove = (e) => {
        if (!resizing) return;
        const w = Math.max(300, Math.min(startW + (e.clientX - startX), window.innerWidth - 24));
        const h = Math.max(240, Math.min(startH + (e.clientY - startY), window.innerHeight - 24));
        panel.style.width = w + 'px';
        panel.style.maxHeight = h + 'px';
        panel.style.height = h + 'px';
    };
    const onUp = () => {
        resizing = false;
        document.removeEventListener('pointermove', onMove);
        document.removeEventListener('pointerup', onUp);
    };
    handle.addEventListener('pointerdown', (e) => {
        const rect = panel.getBoundingClientRect();
        // Auf links/oben verankern, damit Ziehen unten-rechts intuitiv vergrößert.
        panel.style.left = rect.left + 'px';
        panel.style.top = rect.top + 'px';
        panel.style.right = 'auto';
        startX = e.clientX; startY = e.clientY;
        startW = rect.width; startH = rect.height;
        resizing = true;
        document.addEventListener('pointermove', onMove);
        document.addEventListener('pointerup', onUp);
        e.preventDefault();
        e.stopPropagation();
    });
}

// v2: Cache-Format = Array von Gruppen (vorher flache tunes-Liste). Version im Key,
// damit alte Caches (anderes Format) ignoriert werden und nicht "keine Vorschläge" zeigen.
const _tunesCacheKey = (id) => `ai-tunes:v2:${id}`;

// YouTube-Such-Link (kostenlos, keine API): öffnet die Trefferliste in neuem Tab.
function _tuneYouTubeUrl(tune, title) {
    const q = [tune, title, 'hymn'].filter(Boolean).join(' ');
    return 'https://www.youtube.com/results?search_query=' + encodeURIComponent(q);
}

// Eine Empfehlung als <li> (mit ▶ YouTube-Suche, 👎 für Archiv-Werke).
function _tuneItemHtml(t, esc) {
    const works = t.worksId ? String(t.worksId) : '';
    const isOrgan = !!t.organ;
    // Nutzungs-Hinweise (server-seitig, nur reguläre Messen): TEXT = genau dieses Werk,
    // MELODIE = irgendein Werk mit demselben Tune. Hilft gegen Wiederholung.
    const _fmtU = iso => { const [y, m, d] = String(iso).split('-'); return `${+m}/${+d}/${y}`; };
    let lastUsedHtml = '';
    if (isOrgan) {
        // Orgelwerke: zeigen wann das Werk zuletzt gespielt wurde (bzw. als Nächstes geplant / nie).
        if (t.text_last)      lastUsedHtml += `<div class="ai-tune-lastused">Last played: ${_fmtU(t.text_last)}</div>`;
        else if (t.text_next) lastUsedHtml += `<div class="ai-tune-lastused ai-tune-sched">Scheduled: ${_fmtU(t.text_next)}</div>`;
        else                  lastUsedHtml += `<div class="ai-tune-lastused ai-tune-never">Never played</div>`;
    } else if (works || t.tune) {
        // Zeile 1 — Text (genau dieses Stück)
        if (t.text_last)      lastUsedHtml += `<div class="ai-tune-lastused">Text last used: ${_fmtU(t.text_last)}</div>`;
        else if (t.text_next) lastUsedHtml += `<div class="ai-tune-lastused ai-tune-sched">Text scheduled: ${_fmtU(t.text_next)}</div>`;
        else                  lastUsedHtml += `<div class="ai-tune-lastused ai-tune-never">Text never used</div>`;
        // Zeile 2 — Melodie (nur wenn sie ein anderes Ereignis als die Textzeile ist)
        const tuneEvt = t.tune_last || t.tune_next;
        const textEvt = t.text_last || t.text_next;
        if (tuneEvt && tuneEvt !== textEvt) {
            lastUsedHtml += t.tune_last
                ? `<div class="ai-tune-tuneused">Same melody: ${_fmtU(t.tune_last)}</div>`
                : `<div class="ai-tune-tuneused ai-tune-sched">Melody scheduled: ${_fmtU(t.tune_next)}</div>`;
        }
    }
    const lib = t.in_library ? ' ai-tune-inlib' : '';
    const organ = isOrgan ? ' ai-tune-organ' : '';      // Orgelvorschlag
    const metaSource = t.source && t.source !== 'ai' && t.source !== 'organ' ? t.source : '';
    const meta = [t.slot, metaSource, t.ref]
        .filter(Boolean).map(esc).join(' · ');
    // 👁-Auge: bei Orgelwerken immer (Noten/Web-Suche); bei Hymnen nur wenn ein Archiv-Werk
    // mit Datei vorhanden ist (zeigt Melodie-PDF, sonst erste Datei). Kein File → kein Auge.
    const showEye = isOrgan || (works && t.has_file);
    const eyeBtn = showEye
        ? `<button type="button" class="ai-tune-eye" title="${works ? 'Show sheet music' : 'Search sheet music online'}">👁</button>`
        : '';
    // ▶ YouTube-Suche (kostenlos, keine API) — nur für Hymnen sinnvoll.
    const ytPart = isOrgan
        ? ''
        : `<a class="ai-tune-yt" href="${esc(_tuneYouTubeUrl(t.tune, t.title))}" target="_blank" rel="noopener" title="Search on YouTube">▶</a>`;
    const firstAction = eyeBtn + ytPart;
    // 🔗 „Link to archive": KI-/Repertoire-Vorschlag → diesen Sonntag einem Archiv-Werk zuordnen.
    const linkBtn = (t.source !== 'archive')
        ? `<button type="button" class="ai-tune-link" title="Save to the archive for this occasion">🔗</button>`
        : '';
    // 👎 nur für echte Archiv-Werke (Works.Disliked — eine Wahrheit pro Werk).
    const downBtn = works
        ? `<button type="button" class="ai-tune-down" title="Don't suggest again">👎</button>`
        : '';
    // 🚫 „Passt nicht zu diesem Anlass" — KI-Vorschläge (Hymnen UND Orgelwerke). Lernt anlass-
    // spezifisch: das Stück wird für genau diesen Anlass künftig nicht mehr vorgeschlagen
    // (anders als das globale 👎).
    const notFitBtn = (t.source === 'ai' || t.source === 'organ')
        ? `<button type="button" class="ai-tune-notfit" title="Doesn't fit this occasion — the AI stops suggesting it here">🚫</button>`
        : '';
    // 🚫 „Passt nicht zu diesem Anlass" für Archiv-Zuordnungen (source 'archive'): löst die
    // WorkLiturgicalOccasion-Verknüpfung genau dieses Anlasses (das Werk bleibt im Archiv und bei
    // allen anderen Anlässen erhalten — analog zum Chorvorschlags-🚫).
    const unlinkBtn = (t.source === 'archive' && works && t.occasion_key)
        ? `<button type="button" class="ai-tune-unlink" title="Doesn't fit this occasion — removes the archive link for this Sunday">🚫</button>`
        : '';
    return `<li class="ai-tune-item${lib}${organ}" draggable="${works ? 'true' : 'false'}" data-tune="${esc(t.tune || t.title)}" data-works="${esc(works)}" data-occasion="${esc(t.occasion_key || '')}">
        <div class="ai-tune-main">
            <div class="ai-tune-name">${esc(t.tune || t.title)}${t.in_library ? '<span class="ai-tune-lib" title="In repertoire">✓ Repertoire</span>' : ''}</div>
            ${t.title && t.tune ? `<div class="ai-tune-hymn">${esc(t.title)}</div>` : ''}
            ${meta ? `<div class="ai-tune-slot">${meta}</div>` : ''}
            ${lastUsedHtml}
            ${t.reason ? `<div class="ai-tune-reason">${esc(t.reason)}</div>` : ''}
        </div>
        <div class="ai-tune-actions">
            ${firstAction}
            ${linkBtn}
            ${downBtn}
            ${notFitBtn}
            ${unlinkBtn}
        </div>
    </li>`;
}

// Eine Akkordeon-Gruppe als HTML (auch einzeln nutzbar, z. B. um die Orgel-Gruppe nachträglich anzuhängen).
function _groupHtml(g, esc) {
    return `
        <div class="ai-tunes-group collapsed" data-key="${esc(g.key || '')}">
            <div class="ai-tunes-group-hd"><span class="ai-tunes-chev">▾</span><span class="ai-tunes-group-label">${esc(g.label)}</span><span class="ai-tunes-count">${g.items.length}</span></div>
            <ul class="ai-tunes-list">${g.items.map(t => _tuneItemHtml(t, esc)).join('')}</ul>
        </div>`;
}

// „Recently used (last 90 days)": Stücke aus ALLEN Gruppen, die laut Server `recent_used` sind,
// werden in eine eigene Gruppe am Ende ausgelagert (gegen Wiederholung der immer gleichen Stücke).
function _withRecentGroup(groups) {
    const recent = [];
    const out = (groups || []).filter(g => g.key !== 'recent').map(g => {
        const keep = [], move = [];
        (g.items || []).forEach(it => (it.recent_used ? move : keep).push(it));
        recent.push(...move);
        return { ...g, items: keep };
    }).filter(g => g.items.length);
    if (recent.length) out.push({ key: 'recent', label: '🔁 Recently used (last 90 days)', items: recent });
    return out;
}

function _renderTunesGroups(body, groups, esc) {
    // Akkordeon: beim Öffnen sind ALLE Kategorien zu — der Nutzer klappt gezielt eine auf.
    const list = Array.isArray(groups) ? groups.filter(g => g.items?.length) : [];
    if (!list.length) { body.innerHTML = '<div class="ai-tunes-empty">No suggestions found.</div>'; return; }
    body.innerHTML = list.map(g => _groupHtml(g, esc)).join('');
}

// 👎 auf einen Vorschlag mit echtem Archiv-Werk → Werk-Flag Works.Disliked
// (eine Wahrheit pro Werk).
async function _rateWorkDisliked(worksId, disliked) {
    try {
        await fetch('/api/work-disliked.php', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
            body: JSON.stringify({ workId: Number(worksId), disliked: !!disliked })
        });
    } catch (e) { logger.error('[ai-tunes] disliked', e); }
}

// „Passt nicht zu diesem Anlass" (nur KI-Vorschläge): anlass-spezifisch ablehnen → die KI
// schlägt die Melodie für diesen Anlass künftig nicht mehr vor (siehe hymn-ai-reject.php).
async function _rejectTuneForOccasion(serviceId, tune) {
    try {
        const r = await fetch('/api/hymn-ai-reject.php', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
            body: JSON.stringify({ service_id: serviceId, tune })
        });
        return r.ok;
    } catch (e) { logger.error('[ai-tunes] reject', e); return false; }
}

// 👎 entfernt den Tune auch aus dem gecachten Ergebnis (sonst käme er beim
// nächsten Öffnen aus dem Cache zurück, obwohl er serverseitig geblockt ist).
function _dropTuneFromCache(cacheKey, tuneUpper) {
    try {
        const cached = JSON.parse(localStorage.getItem(cacheKey) || 'null');
        if (!Array.isArray(cached)) return;
        const next = cached
            .map(g => ({ ...g, items: (g.items || []).filter(t => String(t.tune || t.title || '').toUpperCase() !== tuneUpper) }))
            .filter(g => g.items.length);
        if (next.length) localStorage.setItem(cacheKey, JSON.stringify(next));
        else localStorage.removeItem(cacheKey);
    } catch { /* ignore */ }
}

// 👎 gilt GLOBAL (pro Werk, alle Anlässe) → den Tune aus ALLEN gecachten Service-Ergebnissen
// entfernen, sonst taucht er an anderen Sonntagen aus deren (älterem) Cache wieder auf.
function _dropTuneFromAllCaches(tuneUpper) {
    try {
        const keys = [];
        for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            if (key && key.startsWith('ai-tunes:')) keys.push(key);
        }
        keys.forEach(k => _dropTuneFromCache(k, tuneUpper));   // erst sammeln, dann löschen (Index-Shift)
    } catch { /* ignore */ }
}

export async function showServiceTunesPanel(dlg) {
    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

    const existing = document.querySelector('.ai-tunes-panel');
    if (existing) { existing.remove(); return; }   // Toggle: nur ausblenden — Cache bleibt erhalten
    if (!currentService || !currentService.id) return;

    const cacheKey = _tunesCacheKey(currentService.id);

    const panel = document.createElement('div');
    panel.className = 'ai-tunes-panel';
    panel.innerHTML = `
        <div class="ai-tunes-hd">
            <span>✨ Matching Hymn Tunes</span>
            <button type="button" class="ai-tunes-collapse-all" title="Collapse all categories">⊟</button>
            <button type="button" class="ai-tunes-close" title="Close (results stay saved)">&times;</button>
        </div>
        <div class="ai-tunes-bd"><div class="ai-tunes-loading">Searching for matching tunes…</div></div>
        <div class="ai-tunes-ft">
            <button type="button" class="ai-tunes-organ-btn" title="Suggest organ works for this service (based on the pieces you've selected)">🎹 Organ works</button>
            <button type="button" class="ai-tunes-refresh-btn" title="Reload suggestions (fresh from the database)">🔄 Refresh</button>
        </div>
        <div class="ai-tunes-resize" title="Drag to resize"></div>`;
    // An <body> (NICHT ins Modal): das Modal hat transform → würde fixed-Positionierung
    // brechen (Panel verschwindet beim Drag). So bleibt es echt viewport-fix & neben dem Modal.
    document.body.appendChild(panel);
    // Panel + zugehörigen ESC-Listener entfernen (+ Drag&Drop-Listener am Modal)
    const closePanel = () => {
        document.removeEventListener('keydown', escHandler, true);
        document.body.classList.remove('ai-tunes-dragging');
        // Drop-Zonen (dragover/leave/drop) sind jetzt zentral/persistent via installWorkSlotDropTargets
        // → kein Cleanup hier. Nur den panel-spezifischen change-Listener entfernen.
        dlg.removeEventListener('change', onSlotChange);
        panel.remove();
    };
    // ESC: erst das Panel schließen (vor modalManager, der sonst das Service-Modal zumacht).
    // Capture-Phase → läuft vor dem Bubble-Listener des modalManagers. Erst beim 2. ESC
    // (Panel weg) greift dann der modalManager und schließt das Service-Modal.
    const escHandler = (ev) => {
        if (ev.key !== 'Escape') return;
        if (!document.body.contains(panel)) { document.removeEventListener('keydown', escHandler, true); return; }
        /* This Escape already closed something that lies above the panel (the help strip of the
           dialog, the link picker: bindEscapeClose() in modal-manager.js, whose listener runs
           first). One Escape closes one thing. */
        if (ev.defaultPrevented) return;
        // Der Link-Picker liegt ÜBER dem Panel und managt seinen ESC selbst → solange er
        // offen ist, hier nichts tun (sonst würde ESC das Panel statt des Pickers schließen).
        if (_linkPickerEl) return;
        // Liegt ein höheres modalManager-Overlay über dem Panel (Noten-Vorschau)?
        // Dann NICHT das Panel schließen — Event durchlassen, modalManager schließt das oberste
        // Overlay zuerst. Nur wenn das Service-Modal selbst oben liegt, greift das Panel.
        const top = modalManager.stack[modalManager.stack.length - 1];
        if (top && top.element !== dlg) return;
        ev.preventDefault();
        ev.stopImmediatePropagation();
        closePanel();
    };
    document.addEventListener('keydown', escHandler, true);
    // Schließt das Modal (X / ESC / closeAll) → Panel vollständig mit aufräumen.
    dlg.addEventListener('modal-closed', closePanel, { once: true });

    // × = nur schließen. Ergebnisse bleiben (Cache + server-seitig) → erneutes Öffnen ist sofort
    // da, kein neuer AI-Call. Frisch suchen macht ausschließlich der 🔄-Button.
    panel.querySelector('.ai-tunes-close').addEventListener('click', closePanel);
    makeTunesPanelDraggable(panel, panel.querySelector('.ai-tunes-hd'));
    makeTunesPanelResizable(panel, panel.querySelector('.ai-tunes-resize'));

    const body = panel.querySelector('.ai-tunes-bd');

    // ── Filter: 👎-abgelehnte sind IMMER weg. ──
    function applyFilters() {
        body.querySelectorAll('.ai-tune-item').forEach(li => {
            // `used` = Werk steckt bereits in einem Modal-Slot → ausblenden (kommt zurück, wenn der Slot geleert wird)
            li.hidden = li.dataset.used === '1' || li.classList.contains('rated-bad');
        });
        // Gruppen ohne sichtbare Einträge ausblenden + Zähler-Badge auf SICHTBARE Einträge setzen
        // (fliegt ein Stück per 👎 raus → Anzahl geht um eins runter).
        body.querySelectorAll('.ai-tunes-group').forEach(g => {
            const visible = [...g.querySelectorAll('.ai-tune-item')].filter(li => !li.hidden).length;
            g.hidden = visible === 0;
            const badge = g.querySelector('.ai-tunes-count');
            if (badge) badge.textContent = visible;
        });
    }

    // ── Drag & Drop: Vorschlag (mit echtem Werk) → Musik-Slot im Service-Modal ──
    // Zieh-Start am Vorschlag: Werk-ID + Label in den DataTransfer.
    body.addEventListener('dragstart', (ev) => {
        const li = ev.target.closest('.ai-tune-item');
        // nur vom Haupt-Bereich ziehen (nicht von den Action-Buttons → Klicks bleiben zuverlässig)
        if (!li || !li.dataset.works || ev.target.closest('.ai-tune-actions')) { ev.preventDefault(); return; }
        ev.dataTransfer.setData('text/x-church-work', JSON.stringify({ worksId: li.dataset.works, label: li.dataset.tune || '' }));
        ev.dataTransfer.effectAllowed = 'copy';
        document.body.classList.add('ai-tunes-dragging');   // Slots als Drop-Zonen hervorheben
    });
    // Drag-Hervorhebung restlos entfernen: body-Klasse + alle gepunkteten Slot-Outlines.
    const _clearDropHighlight = () => {
        document.body.classList.remove('ai-tunes-dragging');
        dlg.querySelectorAll('.ai-slot-drop-active').forEach(el => el.classList.remove('ai-slot-drop-active'));
    };
    body.addEventListener('dragend', _clearDropHighlight);

    // Drop-Ziele (music-select-Felder) sind jetzt zentral via installWorkSlotDropTargets(dlg)
    // beim Modal-Öffnen registriert — gilt für KI-Assistent UND Chorvorschläge gleichermaßen.
    const SLOT_SEL = '.music-field-row[data-field-type="music-select"]';

    // Sobald ein Werk in einem Musik-Slot landet (Drag-Drop ODER manuelle Auswahl im Modal),
    // wird der zugehörige Vorschlag in der Matching-Liste AUSGEBLENDET (nicht gelöscht) — wird der
    // Slot später geleert, taucht er wieder auf. Ein change-Listener deckt Drop + Auswahl ab.
    const _markUsed = (worksId, used) => {
        if (!worksId || isSentinelValue(worksId)) return;
        body.querySelectorAll(`.ai-tune-item[data-works="${CSS.escape(String(worksId))}"]`).forEach(li => {
            if (used) li.dataset.used = '1'; else delete li.dataset.used;
        });
        applyFilters();
    };
    const _normWork = (v) => (v && !isSentinelValue(v)) ? String(v) : '';
    const onSlotChange = (e) => {
        const sel = e.target;
        if (!sel?.matches?.('select') || !sel.closest(SLOT_SEL)) return;
        const newVal = _normWork(sel.value);
        const oldVal = sel.dataset.prevWork || '';
        if (oldVal && oldVal !== newVal) _markUsed(oldVal, false);   // Slot geleert/geändert → Vorschlag zurück
        if (newVal) _markUsed(newVal, true);                         // neues Werk → Vorschlag ausblenden
        sel.dataset.prevWork = newVal;
    };
    dlg.addEventListener('change', onSlotChange);

    // Beim (Neu-)Rendern: Vorschläge ausblenden, deren Werk im Modal BEREITS gewählt ist
    // (nicht nur live beim Auswählen) — sonst bleibt ein schon eingeplanter Tune in der Liste.
    // Setzt zugleich prevWork je Slot, damit das Leeren später erkannt wird.
    const _pruneAlreadySelected = () => {
        dlg.querySelectorAll(`${SLOT_SEL} select`).forEach(sel => {
            const v = _normWork(sel.value);
            sel.dataset.prevWork = v;
            if (v) _markUsed(v, true);
        });
    };

    // Klicks auf die Item-Actions (Event-Delegation).
    body.addEventListener('click', (ev) => {
        // Kategorie ein-/ausklappen (Klick auf die Gruppen-Überschrift).
        // Akkordeon: immer nur EINE Gruppe offen — eine aufklappen schließt die anderen.
        const hd = ev.target.closest('.ai-tunes-group-hd');
        if (hd) {
            const grp = hd.parentElement;
            const wasOpen = !grp.classList.contains('collapsed');
            body.querySelectorAll('.ai-tunes-group').forEach(g => g.classList.add('collapsed'));
            if (!wasOpen) grp.classList.remove('collapsed');
            return;
        }
        const li = ev.target.closest('.ai-tune-item');
        if (!li) return;
        const tune = li.dataset.tune || '';
        if (!tune) return;
        // 👁 Noten ansehen. Lokal vorhanden → PDF-Modal; sonst → Noten-Suche im Web.
        if (ev.target.closest('.ai-tune-eye')) {
            const works = li.dataset.works || '';
            if (works) {
                import('/src/components/PdfPreviewSimple.js').then(({ PdfPreviewSimple }) => {
                    new PdfPreviewSimple().showForWork(works, `Sheet music: ${tune}`);
                }).catch(e => { logger.error('[ai-tunes] preview', e); notify.error('Could not open sheet music'); });
            } else {
                const sub = li.querySelector('.ai-tune-hymn')?.textContent || '';   // Komponist (Orgel) bzw. Lied
                const q = encodeURIComponent(`${tune} ${sub} sheet music`.trim());
                window.open(`https://www.google.com/search?q=${q}`, '_blank', 'noopener');
            }
            return;
        }
        // 🔗 Mit vorhandenem Archiv-Werk verknüpfen (Anlass dieses Sonntags zuordnen)
        if (ev.target.closest('.ai-tune-link')) {
            _openLinkArchivePicker(li, tune);
            return;
        }
        // 🚫 „Passt nicht zu diesem Anlass" (nur KI-Vorschläge): anlass-spezifisch ablehnen,
        // Item sofort entfernen + aus dem Service-Cache nehmen (kommt beim nächsten Öffnen nicht zurück).
        if (ev.target.closest('.ai-tune-notfit')) {
            _rejectTuneForOccasion(currentService.id, tune).then(ok => {
                if (!ok) { notify.error('Could not save'); return; }
                _dropTuneFromCache(cacheKey, tune.toUpperCase());
                li.remove();
                notify.success(`“${tune}” won’t be suggested for this occasion anymore`);
            });
            return;
        }
        // 🚫 Archiv-Zuordnung lösen: „passt nicht zu diesem Anlass" (source 'archive'). Entfernt die
        // WorkLiturgicalOccasion-Verknüpfung dieses Anlasses — Werk bleibt im Archiv und bei anderen
        // Anlässen erhalten. Sofort ausblenden + aus dem Service-Cache nehmen (kein Nachfragen).
        if (ev.target.closest('.ai-tune-unlink')) {
            const worksId = (li.dataset.works || '').trim();
            const occ = (li.dataset.occasion || '').trim();
            if (!worksId || !occ) { notify.error('No occasion resolved'); return; }
            const prevOpacity = li.style.opacity;
            li.style.opacity = '0.4';   // optimistisch
            fetch('/api/occasion-suggest.php', {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
                body: JSON.stringify({ action: 'unassign', work_id: Number(worksId), occasion_key: occ })
            }).then(async (res) => {
                const d = await res.json().catch(() => ({}));
                if (!res.ok || d.error) throw new Error(d.error || `HTTP ${res.status}`);
                _dropTuneFromCache(cacheKey, tune.toUpperCase());
                li.remove();
                notify.success(`“${tune}” removed from this occasion`);
            }).catch((err) => {
                logger.error('[ai-tunes] unassign', err);
                notify.error('Could not remove link');
                li.style.opacity = prevOpacity;   // wieder einblenden
            });
            return;
        }
        if (ev.target.closest('.ai-tune-down')) {
            const works = (li.dataset.works || '').trim();   // 👎 gibt es nur bei echten Archiv-Werken
            if (!works) return;
            if (li.classList.contains('rated-bad')) {       // toggle aus → neutral
                li.classList.remove('rated-bad');
                _rateWorkDisliked(works, false);
            } else {                                        // 👎 = global blocken → sofort ausblenden
                li.classList.add('rated-bad');
                _rateWorkDisliked(works, true);              // Works.Disliked (eine Wahrheit)
                _dropTuneFromAllCaches(tune.toUpperCase());   // global: aus ALLEN Service-Caches raus (gilt für alle Sonntage)
            }
            applyFilters();   // abgelehnte sofort verstecken (bzw. wieder zeigen)
        }
    });

    // Doppelklick auf einen Vorschlag mit Archiv-Werk → das Werk zum Bearbeiten öffnen.
    // Nur Items mit data-works (echtes Archiv-Werk vorhanden); Klicks auf Action-Buttons /
    // Gruppen-Überschriften ignorieren.
    body.addEventListener('dblclick', (ev) => {
        if (ev.target.closest('.ai-tune-actions, .ai-tunes-group-hd')) return;
        const li = ev.target.closest('.ai-tune-item');
        if (!li) return;
        const works = (li.dataset.works || '').trim();
        if (!works) return;
        window.getSelection?.()?.removeAllRanges();   // vom Doppelklick markierten Text wieder aufheben
        openWorkDetailById(works);
    });

    // 🔗 „Link to archive"-Picker: KI-/Repertoire-Vorschlag existiert schon im Archiv →
    // Archiv-Werk suchen + wählen → Anlass dieses Sonntags aufs Werk schreiben.
    let _linkPickerEl = null;
    function _closeLinkPicker() {
        if (!_linkPickerEl) return;
        _linkPickerEl._offEscape?.();
        _linkPickerEl.remove();
        _linkPickerEl = null;
    }
    function _openLinkArchivePicker(li, tune) {
        _closeLinkPicker();
        const rawName = li.querySelector('.ai-tune-name')?.textContent?.trim() || '';
        const label = rawName || tune || 'this suggestion';
        const subText = 'Find the archive work this tune is. Only this Sunday’s occasion is saved onto that work in the archive.';
        const prefill = (tune || rawName || '').replace(/\s*\(.*$/, '').trim();   // „BICENTENNIAL (You…)" → „BICENTENNIAL"
        const ov = document.createElement('div');
        ov.className = 'ai-link-overlay';
        ov.innerHTML = `
            <div class="ai-link-box" role="dialog" aria-modal="true">
                <div class="ai-link-hd">
                    <span class="ai-link-title">Save “${esc(label)}” to the archive</span>
                    <button type="button" class="ai-link-close" title="Close">&times;</button>
                </div>
                <div class="ai-link-sub">${esc(subText)}</div>
                <input type="text" class="ai-link-search" placeholder="Search archive by title or composer…" autocomplete="off">
                <div class="ai-link-results"><div class="ai-link-hint">Type at least 2 characters…</div></div>
                <div class="ai-link-ft" hidden>
                    <div class="ai-link-confirm-msg"></div>
                    <div class="ai-link-confirm-actions">
                        <button type="button" class="ai-link-cancel">Cancel</button>
                        <button type="button" class="ai-link-save">Save</button>
                    </div>
                </div>
            </div>`;
        document.body.appendChild(ov);
        _linkPickerEl = ov;
        const input   = ov.querySelector('.ai-link-search');
        const results = ov.querySelector('.ai-link-results');
        ov.querySelector('.ai-link-close').onclick = _closeLinkPicker;

        let seq = 0;
        const runSearch = async (q) => {
            const mine = ++seq;
            if (q.trim().length < 2) { results.innerHTML = '<div class="ai-link-hint">Type at least 2 characters…</div>'; return; }
            results.innerHTML = '<div class="ai-link-hint">Searching…</div>';
            try {
                const r = await fetch(`/api/hymn-link-archive.php?action=search&q=${encodeURIComponent(q.trim())}`, { credentials: 'same-origin' });
                const d = await r.json().catch(() => ({}));
                if (mine !== seq) return;   // veraltete Antwort verwerfen
                const rows = d.results || [];
                if (!rows.length) { results.innerHTML = '<div class="ai-link-hint">No matches found.</div>'; return; }
                results.innerHTML = rows.map(w => `
                    <button type="button" class="ai-link-row" data-id="${esc(w.id)}" data-title="${esc(w.title)}">
                        <span class="ai-link-row-title">${esc(w.title)}</span>
                        <span class="ai-link-row-meta">${esc([w.composer, w.tune, w.category].filter(Boolean).join(' · '))}</span>
                    </button>`).join('');
            } catch (e) {
                if (mine !== seq) return;
                logger.error('[ai-tunes] link search', e);
                results.innerHTML = '<div class="ai-link-hint">Search failed.</div>';
            }
        };
        let t = null;
        input.addEventListener('input', () => { clearTimeout(t); const v = input.value; t = setTimeout(() => runSearch(v), 250); });

        // Inline-Bestätigung (KEIN separater confirm-Dialog mehr — der landete hinter dem
        // Picker, weil das ai-tunes-Panel auf extremem z-index liegt). Auswahl füllt den
        // Footer, „Save" führt die Verknüpfung aus.
        const ft        = ov.querySelector('.ai-link-ft');
        const ftMsg     = ov.querySelector('.ai-link-confirm-msg');
        const saveBtn   = ov.querySelector('.ai-link-save');
        const cancelBtn = ov.querySelector('.ai-link-confirm-actions .ai-link-cancel');
        let selected = null;   // { workId, wTitle }

        const clearSelection = () => {
            selected = null;
            ft.hidden = true;
            results.querySelectorAll('.ai-link-row.selected').forEach(r => r.classList.remove('selected'));
        };

        results.addEventListener('click', (e) => {
            const row = e.target.closest('.ai-link-row');
            if (!row) return;
            const workId = parseInt(row.dataset.id || '0', 10);
            const wTitle = row.dataset.title || '';
            if (!workId) return;
            selected = { workId, wTitle };
            results.querySelectorAll('.ai-link-row.selected').forEach(r => r.classList.remove('selected'));
            row.classList.add('selected');
            ftMsg.textContent = `Save this Sunday’s occasion onto “${wTitle}” in the archive?`;
            saveBtn.textContent = 'Save';
            ft.hidden = false;
        });

        cancelBtn.addEventListener('click', clearSelection);

        saveBtn.addEventListener('click', async () => {
            if (!selected) return;
            const { workId, wTitle } = selected;
            saveBtn.disabled = true; cancelBtn.disabled = true;
            try {
                const r = await fetch('/api/hymn-link-archive.php', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
                    body: JSON.stringify({ action: 'link', work_id: workId, service_id: currentService.id })
                });
                const d = await r.json().catch(() => ({}));
                if (!r.ok || !d.ok) throw new Error(d?.error || `HTTP ${r.status}`);
                _closeLinkPicker();
                // Vorschlag bleibt; nur der Anlass wurde gespeichert.
                li.querySelector('.ai-tune-link')?.remove();
                notify.success(`Saved to “${wTitle}” for this occasion.`);
            } catch (err) {
                logger.error('[ai-tunes] link', err);
                notify.error('Could not save to the archive.');
                saveBtn.disabled = false; cancelBtn.disabled = false;
            }
        });

        // Neue Suche verwirft eine offene Auswahl (Footer schließt).
        input.addEventListener('input', clearSelection);

        // Eigenständiges, viewport-zentriertes Modal — bewusst NICHT via modalManager:
        // der bindet ein Folge-Overlay an die Bounds des darunterliegenden Service-Modals
        // (dynamic-layout-dialog) und vergibt einen niedrigen z-index. Hier eigener Backdrop
        // (rgba-Hintergrund am Overlay) + z-index über dem ai-tunes-Panel (siehe CSS).
        ov.classList.add('modal-active');
        ov.addEventListener('click', (e) => { if (e.target === ov) _closeLinkPicker(); });   // Backdrop-Klick schließt
        /* Escape closes the picker first, before the panel and the service dialog under it. It is
           registered like the other overlays (bindEscapeClose), so that it also comes before the
           help strip of the dialog, which was opened earlier. */
        ov._offEscape = bindEscapeClose(ov, _closeLinkPicker);
        setTimeout(() => { input.focus(); if (prefill && prefill.length >= 2) { input.value = prefill; runSearch(prefill); } }, 30);
    }

    // Frisch aus der DB laden (ignoriert + überschreibt den Cache).
    // Orgelvorschläge werden NICHT mehr automatisch geladen — nur auf Knopfdruck (🎹-Button),
    // damit sie auf die bereits gewählten Stücke Bezug nehmen können.
    async function loadFresh() {
        body.innerHTML = '<div class="ai-tunes-loading">Searching for matching tunes…</div>';
        try {
            const res = await fetch('/api/ai-tunes-suggest.php', {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
                body: JSON.stringify({ service_id: currentService.id })
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
            const groups = data.groups || [];
            const hasItems = groups.some(g => g.items?.length);
            // Nur echte Ergebnisse cachen (leer → nächstes Öffnen versucht es erneut)
            if (hasItems) { try { localStorage.setItem(cacheKey, JSON.stringify(groups)); } catch { /* ignore */ } }
            else { try { localStorage.removeItem(cacheKey); } catch { /* ignore */ } }
            _renderTunesGroups(body, _withRecentGroup(groups), esc);
            applyFilters();
            _pruneAlreadySelected();   // bereits im Modal gewählte Werke ausblenden
        } catch (e) {
            logger.error('[ai-tunes] failed', e);
            body.innerHTML = `<div class="ai-tunes-error">Error: ${esc(e.message || 'Could not load suggestions')}</div>`;
        }
    }

    // ⊟ Alle Kategorien zuklappen (Akkordeon: immer nur eine gleichzeitig offen)
    panel.querySelector('.ai-tunes-collapse-all').addEventListener('click', () => {
        body.querySelectorAll('.ai-tunes-group').forEach(g => g.classList.add('collapsed'));
    });

    // 🔄 Neu suchen (frisch, überschreibt den Cache)
    panel.querySelector('.ai-tunes-refresh-btn').addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        const orig = btn.textContent;
        btn.disabled = true; btn.textContent = '🔄 Loading…';
        try { localStorage.removeItem(cacheKey); } catch { /* ignore */ }
        await loadFresh();
        btn.disabled = false; btn.textContent = orig;
    });

    // 🎹 Orgelwerke manuell laden — bezieht sich auf die im Modal bereits gewählten Stücke
    // (Server liest sie aus dem Dienst). Hängt die Orgel-Gruppe ans Panel an.
    panel.querySelector('.ai-tunes-organ-btn').addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        const orig = btn.textContent;
        btn.disabled = true; btn.textContent = '🎹 Loading…';
        try {
            const res = await fetch('/api/ai-organ-suggest.php', {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
                body: JSON.stringify({ service_id: currentService.id })
            });
            const od = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(od?.error || `HTTP ${res.status}`);
            const organGroups = (od.groups || []).filter(g => g.items?.length);
            body.querySelectorAll('.ai-tunes-group[data-key="organ"]').forEach(el => el.remove());   // alte Orgel-Gruppe weg
            if (!organGroups.length) { notify.info('No organ suggestions found.'); return; }
            const html = organGroups.map(g => _groupHtml(g, esc)).join('');
            const recentEl = body.querySelector('.ai-tunes-group[data-key="recent"]');
            if (recentEl) recentEl.insertAdjacentHTML('beforebegin', html);   // vor „Recently used" einsortieren
            else body.insertAdjacentHTML('beforeend', html);
            applyFilters();
            _pruneAlreadySelected();
            // Frisch geladene Orgel-Gruppe aufklappen, damit sie sofort sichtbar ist
            body.querySelector('.ai-tunes-group[data-key="organ"]')?.classList.remove('collapsed');
            // Orgel-Gruppe in den Cache übernehmen → überlebt Reopen/Re-Login wie die übrigen
            // Gruppen (kein erneuter 🎹-Klick / KI-Call nötig).
            try {
                const cur = JSON.parse(localStorage.getItem(cacheKey) || 'null');
                const arr = (Array.isArray(cur) ? cur : []).filter(g => g && g.key !== 'organ');
                arr.push(...organGroups);
                localStorage.setItem(cacheKey, JSON.stringify(arr));
            } catch { /* ignore */ }
        } catch (err) {
            logger.error('[ai-tunes] organ', err);
            notify.error('Could not load organ suggestions.');
        } finally {
            btn.disabled = false; btn.textContent = orig;
        }
    });

    // Gespeicherte Ergebnisse (überleben Reload/Session) → sofort zeigen, kein AI-Call
    let cached = null;
    try { cached = JSON.parse(localStorage.getItem(cacheKey) || 'null'); } catch { /* ignore */ }
    // Nur gültiges Gruppen-Format aus dem Cache nutzen (sonst frisch laden)
    if (Array.isArray(cached) && cached.some(g => g && Array.isArray(g.items))) {
        _renderTunesGroups(body, _withRecentGroup(cached), esc);
        applyFilters();
        _pruneAlreadySelected();   // bereits im Modal gewählte Werke ausblenden
        return;
    }

    // Erstes Laden eines Dienstes. Folge-Öffnungen kommen aus dem Cache (kein AI-Call).
    await loadFresh();
}
